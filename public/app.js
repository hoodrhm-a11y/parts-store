// Small progressive enhancements. The site works without this file.
document.addEventListener('DOMContentLoaded', () => {
  // Search mode tabs: change the hint text and remember the mode.
  const tabs = document.querySelectorAll('[data-search-tab]');
  const input = document.getElementById('q');
  const mode = document.getElementById('mode');
  tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      tabs.forEach((t) => t.setAttribute('aria-selected', 'false'));
      tab.setAttribute('aria-selected', 'true');
      if (input) input.placeholder = tab.dataset.placeholder;
      if (mode) mode.value = tab.dataset.searchTab;
      input && input.focus();
    });
  });

  // Copy buttons (admin supplier orders).
  document.querySelectorAll('[data-copy]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const box = document.getElementById(btn.dataset.copy);
      if (!box) return;
      const label = btn.textContent;
      try {
        await navigator.clipboard.writeText(box.value);
      } catch (e) {
        box.select();
        document.execCommand('copy');
      }
      btn.textContent = 'Copied ✓';
      setTimeout(() => { btn.textContent = label; }, 1800);
    });
  });

  // Quantity steppers.
  document.querySelectorAll('[data-step]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const field = document.getElementById(btn.dataset.target);
      if (!field) return;
      const min = Number(field.min || 0);
      const max = Number(field.max || 20);
      field.value = String(Math.min(max, Math.max(min, Number(field.value || 0) + Number(btn.dataset.step))));
    });
  });
});
