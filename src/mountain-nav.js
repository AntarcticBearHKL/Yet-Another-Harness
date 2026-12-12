'use strict';

(function () {
  const MAX_BARS = 80;
  const instances = [];

  function preview(node) {
    const text = String(node?.innerText || node?.textContent || '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) return '';
    return text.length > 80 ? `${text.slice(0, 80)}…` : text;
  }

  function attach(options = {}) {
    const scroll = options.scroll;
    const host = options.host;
    if (!scroll || !host) return null;
    if (scroll.__yahMountainNav) return scroll.__yahMountainNav;
    const nav = document.createElement('nav');
    nav.className = 'mountain-nav empty';
    nav.setAttribute(
      'aria-label',
      options.label ? `${options.label}跳转` : '内容跳转'
    );
    host.append(nav);

    let targets = [];
    let barTargets = [];
    let scrollRaf = 0;
    let buildTimer = 0;
    let disposed = false;

    const resolve = () => {
      const source =
        typeof options.targets === 'function'
          ? options.targets()
          : options.targets;
      return [...(source || [])].filter(
        (node) => node && node.isConnected
      );
    };

    const sampleIndexes = (length) => {
      const max = Math.max(
        4,
        Math.min(120, Number(options.maxBars) || MAX_BARS)
      );
      if (length <= max) return Array.from({ length }, (_, index) => index);
      const indexes = [];
      for (let index = 0; index < max; index += 1) {
        indexes.push(Math.round((index * (length - 1)) / (max - 1)));
      }
      return [...new Set(indexes)];
    };

    const position = () => {
      if (disposed) return;
      const hostRect = host.getBoundingClientRect();
      const rect = scroll.getBoundingClientRect();
      if (
        rect.width < 40 ||
        rect.height < 60 ||
        hostRect.width < 40 ||
        hostRect.height < 60
      ) {
        nav.classList.add('empty');
        return;
      }
      const top = Math.round(
        rect.top - hostRect.top + rect.height / 2
      );
      const height = Math.round(Math.max(48, rect.height - 28));
      const right = Math.round(
        Math.max(8, hostRect.right - rect.right + 14)
      );
      nav.style.top = `${top}px`;
      nav.style.maxHeight = `${height}px`;
      nav.style.right = `${right}px`;
      nav.classList.toggle('empty', targets.length === 0);
    };

    const update = () => {
      if (disposed || targets.length === 0) return;
      const bars = [...nav.querySelectorAll('.mountain-nav-bar')];
      if (bars.length === 0) return;
      const scrollRect = scroll.getBoundingClientRect();
      const atBottom =
        scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 32;
      let activeTarget = 0;
      if (atBottom) {
        activeTarget = targets.length - 1;
      } else {
        targets.forEach((target, index) => {
          if (target.getBoundingClientRect().top - scrollRect.top <= 24) {
            activeTarget = index;
          }
        });
      }
      let activeBar = 0;
      let best = Infinity;
      barTargets.forEach((targetIndex, index) => {
        const distance = Math.abs(targetIndex - activeTarget);
        if (distance < best) {
          best = distance;
          activeBar = index;
        }
      });
      bars.forEach((bar, index) => {
        const distance = Math.abs(index - activeBar);
        const factor = Math.exp(
          -(distance * distance) / (2 * 1.15 * 1.15)
        );
        const width = Math.round(26 + 24 * factor);
        bar.style.setProperty('--bar-width', `${width}px`);
        bar.classList.toggle('active', index === activeBar);
      });
    };

    const build = () => {
      if (disposed) return;
      targets = resolve();
      barTargets = sampleIndexes(targets.length);
      nav.replaceChildren();
      for (const targetIndex of barTargets) {
        const target = targets[targetIndex];
        if (!target) continue;
        const bar = document.createElement('button');
        bar.type = 'button';
        bar.className = 'mountain-nav-bar';
        const title =
          preview(target) ||
          `${options.label || '条目'} ${targetIndex + 1}`;
        bar.title = title;
        bar.setAttribute('aria-label', `跳转到 ${title}`);
        bar.addEventListener('click', () => {
          const rect = scroll.getBoundingClientRect();
          const top =
            scroll.scrollTop +
            target.getBoundingClientRect().top -
            rect.top -
            8;
          scroll.scrollTo({ top, behavior: 'smooth' });
        });
        nav.append(bar);
      }
      position();
      update();
    };

    const scheduleBuild = () => {
      if (disposed) return;
      clearTimeout(buildTimer);
      buildTimer = setTimeout(build, 120);
    };

    const onScroll = () => {
      if (scrollRaf) return;
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = 0;
        update();
      });
    };

    const onResize = () => {
      position();
      update();
    };

    scroll.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onResize);
    const observer =
      typeof MutationObserver === 'function'
        ? new MutationObserver(scheduleBuild)
        : null;
    observer?.observe(options.mutationRoot || scroll, {
      childList: true,
      subtree: options.subtree === true,
    });
    const resizeObserver =
      typeof ResizeObserver === 'function'
        ? new ResizeObserver(onResize)
        : null;
    resizeObserver?.observe(scroll);
    resizeObserver?.observe(host);

    scheduleBuild();
    requestAnimationFrame(build);

    const instance = {
      nav,
      refresh: scheduleBuild,
      destroy() {
        disposed = true;
        clearTimeout(buildTimer);
        if (scrollRaf) cancelAnimationFrame(scrollRaf);
        scroll.removeEventListener('scroll', onScroll);
        window.removeEventListener('resize', onResize);
        observer?.disconnect();
        resizeObserver?.disconnect();
        nav.remove();
        delete scroll.__yahMountainNav;
        const index = instances.indexOf(instance);
        if (index >= 0) instances.splice(index, 1);
      },
    };
    scroll.__yahMountainNav = instance;
    instances.push(instance);
    return instance;
  }

  function refresh() {
    for (const instance of instances) instance.refresh();
  }

  window.YahMountainNav = { attach, refresh };
})();
