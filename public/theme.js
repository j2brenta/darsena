// Runs before the page is drawn, so a chosen theme never flashes in the other one.
try { document.documentElement.dataset.theme = localStorage.getItem('theme') ?? ''; } catch { /* storage is off: follow the system */ }
