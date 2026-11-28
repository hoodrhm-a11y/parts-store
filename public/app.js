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

  // Shrink big photos in the browser before upload (keeps them under the 1.5 MB limit).
  document.querySelectorAll('input[type=file][data-compress]').forEach((input) => {
    input.addEventListener('change', async () => {
      if (!window.DataTransfer || !input.files) return;
      const out = new DataTransfer();
      for (const file of Array.from(input.files).slice(0, 3)) {
        if (file.size <= 1400000 || !/^image\/(jpeg|png|webp)$/.test(file.type)) { out.items.add(file); continue; }
        try {
          const img = await createImageBitmap(file);
          const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(img.width * scale); canvas.height = Math.round(img.height * scale);
          canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
          const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.82));
          out.items.add(blob ? new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' }) : file);
        } catch (e) { out.items.add(file); }
      }
      input.files = out.files;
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
