// Runs before the page is drawn, so it never flashes in the other theme.
(() => {
  const root = document.documentElement;
  let theme = 'light';
  // An institute can offer the light theme alone.
  if (!root.dataset.only) try { theme = localStorage.getItem('theme') === 'dark' ? 'dark' : 'light'; } catch {}
  const apply = () => {
    root.dataset.theme = theme;
    const button = document.querySelector('.theme');
    if (button) button.setAttribute('aria-label', theme === 'light' ? 'Use dark theme' : 'Use light theme');
  };
  apply();
  document.addEventListener('DOMContentLoaded', () => {
    apply();
    document.querySelector('.theme')?.addEventListener('click', () => {
      theme = theme === 'light' ? 'dark' : 'light';
      // Private browsing may refuse to remember it. The switch still works on this page.
      try { localStorage.setItem('theme', theme); } catch {}
      apply();
    });
  });
})();
