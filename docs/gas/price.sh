#!/usr/bin/env bash
# The snapshot behind the dollar figures on the Compare page: ETH's price from Chainlink's ETH/USD feed and the
# median gas price of the last 1,024 blocks, both read from Ethereum mainnet at one block. Run it by hand before
# publishing; it writes compare/price.json, which the page reads from its own folder. A reader's browser fetches
# nothing from other servers.
#
#   ./price.sh
#
# Environment (optional):
#   PRICE_RPC   an Ethereum mainnet RPC (default: the public node the check page uses)
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export PATH="$HOME/.foundry/bin:$PATH"
RPC="${PRICE_RPC:-https://ethereum-rpc.publicnode.com}"
FEED=0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419   # Chainlink ETH / USD on Ethereum mainnet (proxy)
BLOCKS=1024                                       # about 3.4 hours of blocks
OUT="$HERE/../../compare/price.json"

block=$(cast block-number --rpc-url "$RPC")
stamp=$(cast block "$block" --field timestamp --rpc-url "$RPC")
desc=$(cast call "$FEED" 'description()(string)' --block "$block" --rpc-url "$RPC")
decimals=$(cast call "$FEED" 'decimals()(uint8)' --block "$block" --rpc-url "$RPC")
round=$(cast call "$FEED" 'latestRoundData()(uint80,int256,uint256,uint256,uint80)' --block "$block" --rpc-url "$RPC")
history=$(cast rpc eth_feeHistory "$(cast to-hex "$BLOCKS")" "$(cast to-hex "$block")" '[50]' --rpc-url "$RPC")

python3 -I - "$OUT" "$RPC" "$FEED" "$block" "$stamp" "$desc" "$decimals" "$round" "$history" <<'PY'
import json, statistics, sys
from datetime import datetime, timezone
out, rpc, feed, block, stamp, desc, decimals, round_, history = sys.argv[1:]
if desc.strip('"') != 'ETH / USD':
    sys.exit(f'the feed describes itself as {desc}, not "ETH / USD"')
# cast prints each value of the tuple on its own line, a large one followed by " [1.2e9]".
round_id, answer, _, updated, _ = (int(line.split()[0]) for line in round_.splitlines())
h = json.loads(history)
base = [int(x, 16) for x in h['baseFeePerGas'][:-1]]    # the last entry is the next block's
tips = [int(r[0], 16) for r in h['reward']]             # each block's median priority fee
paid = [b + t for b, t in zip(base, tips)]              # what a typical transaction paid a unit of gas
first = int(h['oldestBlock'], 16)
iso = lambda t: datetime.fromtimestamp(t, timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
snap = {
    'block': int(block),
    'time': iso(int(stamp)),
    'rpc': rpc,
    'ethUsd': {
        'feed': feed,
        'round': str(round_id),
        'price': answer / 10 ** int(decimals),
        'updated': iso(updated),
    },
    'gasPrice': {
        'wei': int(statistics.median(paid)),
        'blocks': [first, first + len(paid) - 1],
        'how': 'the median over these blocks of each block\'s base fee plus its median priority fee',
    },
}
with open(out, 'w') as f:
    json.dump(snap, f, indent=2)
    f.write('\n')
print(f"{out}: ${snap['ethUsd']['price']:,.2f} per ETH (round {round_id}), "
      f"{snap['gasPrice']['wei'] / 1e9:.4f} gwei, block {int(block):,} ({snap['time']})")
PY
