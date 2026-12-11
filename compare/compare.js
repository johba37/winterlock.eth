// Compare's Gas / $ switch. The dollar figures come from price.json beside this page: a snapshot of
// ETH's price (Chainlink's ETH/USD feed) and the median gas price, read from Ethereum mainnet by
// docs/gas/price.sh before the site is published. Nothing is read from another server. The choice
// lasts for the page view.
(() => {
  const table = document.querySelector('.cmp-table');
  const sw = table && table.querySelector('.table-switch');
  const note = table && table.querySelector('.cmp-usd-note');
  if (!sw || !note) return;

  // Two significant figures: $0.0025, $0.023, $0.18, $2.1, $21; whole dollars from $100.
  const usd = (gas, p) => {
    const v = (gas * p.gasPrice.wei / 1e18) * p.ethUsd.price;
    return '$' + (v >= 100 ? Math.round(v).toLocaleString('en-US') : v.toPrecision(2));
  };

  const show = (inUsd) => {
    table.classList.toggle('is-usd', inUsd);
    note.hidden = !inUsd;
    for (const b of sw.querySelectorAll('button')) b.setAttribute('aria-pressed', String((b.dataset.unit === 'usd') === inUsd));
  };

  fetch('price.json')
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
    .then((p) => {
      for (const fig of table.querySelectorAll('[data-gas]')) {
        const s = document.createElement('span');
        s.className = 'cmp-usd';
        s.textContent = usd(Number(fig.dataset.gas), p);
        fig.querySelector('.cmp-gas').after(s);
      }
      const day = new Date(p.time).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
      const eth = p.ethUsd.price.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
      const gwei = (p.gasPrice.wei / 1e9).toPrecision(2);
      note.textContent = ` In $: gas only, at ${eth} per ETH (Chainlink) and ${gwei} gwei, the median gas price on Ethereum mainnet up to block ${p.block.toLocaleString('en-US')}, ${day}. A relayer’s fee comes on top when a relayer sends the transaction.`;
      for (const b of sw.querySelectorAll('button')) b.addEventListener('click', () => show(b.dataset.unit === 'usd'));
      sw.hidden = false;
    })
    .catch(() => {});
})();
