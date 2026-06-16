async function getInteractionInventory(page) {
  return await page.evaluate(() => {
    function cssPath(el) {
      if (!(el instanceof Element)) return '';
      const parts = [];
      let current = el;
      while (current && current.nodeType === Node.ELEMENT_NODE && parts.length < 6) {
        let selector = current.nodeName.toLowerCase();
        if (current.id) {
          selector += `#${current.id}`;
          parts.unshift(selector);
          break;
        }
        const classList = [...current.classList].slice(0, 2);
        if (classList.length) selector += `.${classList.join('.')}`;
        parts.unshift(selector);
        current = current.parentElement;
      }
      return parts.join(' > ');
    }

    function riskFor(el) {
      const text = (el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || '').toLowerCase();
      if (/delete|remove|publish|submit|block|suspend|payment|purchase|logout|download all|export/i.test(text)) return 'high';
      if (/save|update|create|upload|verify|cancel/i.test(text)) return 'medium';
      return 'low';
    }

    const selector = [
      'a[href]',
      'button',
      '[role="button"]',
      'input[type="button"]',
      'input[type="submit"]',
      '[data-testid]',
      '[aria-controls]'
    ].join(',');

    return [...document.querySelectorAll(selector)]
      .filter((el) => {
        const style = window.getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
      })
      .map((el, index) => ({
        index,
        tag: el.tagName.toLowerCase(),
        text: (el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || '').trim().replace(/\s+/g, ' ').slice(0, 120),
        href: el.getAttribute('href') || null,
        role: el.getAttribute('role') || null,
        testId: el.getAttribute('data-testid') || null,
        ariaControls: el.getAttribute('aria-controls') || null,
        selector: cssPath(el),
        risk: riskFor(el)
      }));
  });
}

function isSafeInteraction(item) {
  return item && item.risk === 'low';
}

module.exports = { getInteractionInventory, isSafeInteraction };