//! Test double only. Disposable keys and automatic approvals, never a real wallet.
//! Keep the independent transaction seed and its complete log together. Only cold-setup
//! can create a device and then always with fresh entropy. Lost state means lost keys.
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::{Read, Write},
    path::PathBuf,
};
use winterlock_admin_tool::companion::{self, HEIGHT};
use winterlock_core::{
    admin::AdminKeyInfo,
    admin_owner,
    derive::erc8499,
    hex,
    keccak::keccak256,
    keylog::{self, KeyLogStore, KeyUse, TreeRef},
    safe::decode_tx,
    stateless::DEVICE_KEY_BUDGET,
    wots,
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Default, Deserialize, Serialize)]
struct State {
    owner: [u8; 20],
    seed: [u8; 32],
    // Each distinct place has exactly one tree certificate and consumes one signature.
    salts: BTreeMap<String, [u8; 32]>,
    uses: BTreeMap<String, [u8; 32]>,
}

struct Device {
    path: PathBuf,
    state: State,
}

impl Device {
    fn persist(&self) -> Result<()> {
        let data = serde_json::to_vec(&self.state)?;
        let bytes = [keccak256(&data).as_slice(), &data].concat();
        let temp = self.path.with_extension("new");
        let mut f = File::create_new(&temp)?;
        f.write_all(&bytes)?;
        f.sync_all()?;
        fs::rename(&temp, &self.path)?;
        File::open(self.path.parent().unwrap())?.sync_all()?;
        if fs::read(&self.path)? != bytes {
            return Err("device write failed".into());
        }
        Ok(())
    }

    fn load(path: PathBuf) -> Result<Self> {
        let bytes = fs::read(&path)?;
        if bytes.len() < 32 || keccak256(&bytes[32..]) != bytes[..32] {
            return Err("damaged device log".into());
        }
        Ok(Self {
            path,
            state: serde_json::from_slice(&bytes[32..])?,
        })
    }
}

impl KeyLogStore for Device {
    type Error = String;

    fn find_use(&self, _: u64, _: &[u8; 20], root: &wots::Value, index: u64) -> std::result::Result<Option<[u8; 32]>, String> {
        Ok(self.state.uses.get(&format!("{}-{index}", hex::encode(root))).copied())
    }

    fn append_use(&mut self, u: &KeyUse) -> std::result::Result<(), String> {
        let k = format!("{}-{}", hex::encode(&u.root), u.key_index);
        if self.state.uses.insert(k, u.hash).is_some() {
            return Err("one-time key already recorded".into());
        }
        self.persist().map_err(|e| e.to_string())
    }
}

pub fn run(command: &str, info: AdminKeyInfo) -> Result<()> {
    let dir = PathBuf::from(std::env::var("COMPANION_DIR")?);
    let path = dir.join("device.bin");
    // A second instance must never read the same old log. After a crash, fail closed.
    let lock = dir.join("busy");
    fs::create_dir(&lock)?;
    let result = answer(command, info, path);
    fs::remove_dir(lock)?;
    result
}

fn answer(command: &str, info: AdminKeyInfo, path: PathBuf) -> Result<()> {
    if command == "cold-setup" && !path.try_exists()? {
        let state = State {
            owner: info.owner,
            seed: random32()?,
            ..State::default()
        };
        Device { path: path.clone(), state }.persist()?;
    }
    let mut device = Device::load(path)?;
    if device.state.owner != info.owner {
        return Err("wrong admin key".into());
    }
    let root = erc8499::device_root(&device.state.seed);
    let key = erc8499::stateless_f_key(&root)?;
    if command == "cold-setup" {
        let data = [key.public_key().as_slice(), &info.to_cbor()].concat();
        println!("{}", ur::ur::encode(&data, &ur::Type::Custom(companion::SETUP)).to_uppercase());
        return Ok(());
    }

    let mut input = String::new();
    std::io::stdin().read_to_string(&mut input)?;
    let bytes = companion::decode(&input)?;
    let r = companion::parse(&bytes)?;
    let at = &r.at;
    if r.key != key.public_key() || at.owner != info.owner {
        return Err("wrong companion or owner".into());
    }
    let place = admin_owner::tree_place_digest(at);
    let id = hex::encode(&place);
    if !device.state.salts.contains_key(&id) {
        if r.transaction.is_some() {
            return Err("this phone never enrolled that tree".into());
        }
        if device.state.salts.len() as u64 >= DEVICE_KEY_BUDGET {
            return Err("device key budget exhausted".into());
        }
        device.state.salts.insert(id.clone(), random32()?);
        device.persist()?;
    }
    let secret = erc8499::tree_secret_seed_in(&root, &place, HEIGHT, &device.state.salts[&id])?;
    let tree = wots::Tree::create(&admin_owner::tree_seed(at), &secret, HEIGHT, &wots::Prf::SIGNER)?;
    let mut reply = keccak256(&bytes).to_vec();
    if let Some((expected, fields)) = r.transaction {
        if tree.root != expected {
            return Err("wrong key tree".into());
        }
        let tx = decode_tx(fields)?;
        let nonce = tx.nonce.to_u64().ok_or("invalid nonce")?;
        let tref = TreeRef {
            chain: at.chain,
            safe: at.safe,
            root: tree.root,
            start: at.start,
            height: HEIGHT,
        };
        let rec = keylog::record(&mut device, &tref, nonce, &tx.hash(at.chain, &at.safe)).map_err(|e| format!("{e:?}"))?;
        reply.extend(admin_owner::sign_transaction(&rec, &tree, &secret, at.slot, &tx)?);
    } else {
        reply.extend(tree.root);
        reply.extend(admin_owner::sign_tree(&key, at, &tree.root, HEIGHT)?);
    }
    let mut enc = ur::Encoder::new(&reply, 200, companion::ANSWER).map_err(|e| e.to_string())?;
    for _ in 0..enc.fragment_count() {
        println!("{}", enc.next_part().map_err(|e| e.to_string())?.to_uppercase());
    }
    Ok(())
}

fn random32() -> Result<[u8; 32]> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|e| e.to_string())?;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restarts_preserve_the_two_versions_limit_and_damage_stops_signing() {
        let dir = std::env::temp_dir().join(hex::encode(&random32().unwrap()));
        fs::create_dir(&dir).unwrap();
        let path = dir.join("device.bin");
        let mut d = Device {
            path: path.clone(),
            state: State::default(),
        };
        let tree = TreeRef {
            chain: 11155111,
            safe: [1; 20],
            root: [2; wots::N],
            start: 5,
            height: HEIGHT,
        };
        assert_eq!(keylog::record(&mut d, &tree, 5, &[1; 32]).unwrap().key_use().slot, 0);
        let mut restart = Device::load(path.clone()).unwrap();
        assert!(keylog::record(&mut restart, &tree, 5, &[1; 32]).unwrap().already);
        assert_eq!(keylog::record(&mut restart, &tree, 5, &[2; 32]).unwrap().key_use().slot, 1);
        let mut restart = Device::load(path.clone()).unwrap();
        assert!(matches!(
            keylog::record(&mut restart, &tree, 5, &[3; 32]),
            Err(keylog::Refused::ThirdVersion { .. })
        ));
        fs::write(&path, "cut").unwrap();
        assert!(Device::load(path).is_err());
        fs::remove_dir_all(dir).unwrap();
    }
}
