const taskList = document.querySelector('.task-tabs');
const tabs = [...taskList.querySelectorAll('.task')];
const panels = tabs.map(tab => document.getElementById(tab.hash.slice(1)));
const dialog = document.getElementById('detail');
const viewerTitle = document.getElementById('detail-title');
const viewerImage = document.getElementById('detail-image');
const closeButton = document.getElementById('close');
const zoomButton = document.getElementById('zoom');

taskList.setAttribute('role', 'tablist');
tabs.forEach((tab, i) => {
  const panel = panels[i];
  tab.setAttribute('role', 'tab');
  tab.setAttribute('aria-controls', panel.id);
  panel.setAttribute('role', 'tabpanel');
  panel.setAttribute('aria-labelledby', tab.id);
  panel.tabIndex = 0;
});

function showTask(selected) {
  tabs.forEach((tab, i) => {
    const active = i === selected;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
    panels[i].hidden = !active;
    panels[i].classList.toggle('reveal', active);
  });
}

function taskFromHash() {
  const index = tabs.findIndex(tab => tab.hash === location.hash);
  return Math.max(0, index);
}

function choose(index) {
  showTask(index);
  history.replaceState(null, '', tabs[index].hash);
}

tabs.forEach((tab, i) => {
  tab.addEventListener('click', event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    choose(i);
  });
  tab.addEventListener('keydown', event => {
    const vertical = getComputedStyle(taskList).display === 'grid';
    const previous = vertical ? 'ArrowUp' : 'ArrowLeft';
    const next = vertical ? 'ArrowDown' : 'ArrowRight';
    let index;
    if (event.key === previous) index = (i + tabs.length - 1) % tabs.length;
    if (event.key === next) index = (i + 1) % tabs.length;
    if (event.key === 'Home') index = 0;
    if (event.key === 'End') index = tabs.length - 1;
    if (event.key === ' ') index = i;
    if (index === undefined) return;
    event.preventDefault();
    choose(index);
    tabs[index].focus();
  });
});

const mobile = matchMedia('(max-width: 759px)');
function orientTabs() {
  taskList.setAttribute('aria-orientation', mobile.matches ? 'horizontal' : 'vertical');
}
orientTabs();
mobile.addEventListener('change', orientTabs);
showTask(taskFromHash());
window.addEventListener('hashchange', () => {
  if (tabs.some(tab => tab.hash === location.hash)) showTask(taskFromHash());
});

if (typeof dialog.showModal === 'function') {
  document.querySelectorAll('.shot, .expand').forEach(link => {
    link.addEventListener('click', event => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      const panel = link.closest('.sheet');
      viewerImage.classList.remove('natural-size');
      zoomButton.setAttribute('aria-pressed', 'false');
      zoomButton.textContent = '原始尺寸';
      viewerImage.src = link.href;
      viewerImage.alt = panel.querySelector('.shot img').alt;
      viewerTitle.textContent = panel.querySelector('h3').textContent;
      dialog.showModal();
      closeButton.focus();
    });
  });
  zoomButton.addEventListener('click', () => {
    const zoomed = viewerImage.classList.toggle('natural-size');
    zoomButton.setAttribute('aria-pressed', String(zoomed));
    zoomButton.textContent = zoomed ? '适应屏幕' : '原始尺寸';
  });
  closeButton.addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right ||
        event.clientY < box.top || event.clientY > box.bottom) dialog.close();
  });
}
