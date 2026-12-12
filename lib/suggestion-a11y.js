// Keyboard and screen-reader support for the search suggestion lists (place / from / to), added from outside so none of
// the several places that render result rows has to change.
//
// The pattern is the standard ARIA "combobox with a listbox popup": the input keeps focus the whole time, ArrowUp/Down
// move a highlighted option (announced via aria-activedescendant), Enter activates it, Escape closes the list.

/**
 * Where the highlight goes after a key press. `index` is the current option (-1 = none), `count` the number of options.
 * ArrowDown from the last option wraps to none (back to the text box), ArrowUp from none goes to the last option.
 */
export function moveIndex(index, key, count) {
  if (count <= 0) return -1;
  if (key === 'ArrowDown') return index + 1 >= count ? -1 : index + 1;
  if (key === 'ArrowUp') return index <= -1 ? count - 1 : index - 1;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return index;
}

/** Rows that can be chosen: not the loading spinner, the "no results" line or the sticky filter row. */
const isOption = (li) => li.tagName === 'LI' && !li.matches('.loading, .empty, .suggestions-filter-row');

/**
 * @param {HTMLInputElement} inputEl
 * @param {HTMLElement} listEl         the <ul> of suggestions
 * @param {{ hideList: () => void }} opts   closes the list (Escape); app.js owns the back-stack bookkeeping for that
 */
export function enhanceSuggestionList(inputEl, listEl, { hideList }) {
  let active = -1;
  const options = () => [...listEl.children].filter(isOption);
  const isOpen = () => !listEl.classList.contains('hidden');

  inputEl.setAttribute('role', 'combobox');
  inputEl.setAttribute('aria-autocomplete', 'list');
  inputEl.setAttribute('aria-expanded', 'false');
  if (listEl.id) inputEl.setAttribute('aria-controls', listEl.id);
  if (!inputEl.hasAttribute('aria-label') && !inputEl.labels?.length) {
    inputEl.setAttribute('aria-label', inputEl.placeholder || 'Search');
  }
  listEl.setAttribute('role', 'listbox');

  function highlight(next) {
    const opts = options();
    opts.forEach((o) => { o.classList.remove('active'); o.setAttribute('aria-selected', 'false'); });
    active = next;
    if (active >= 0 && opts[active]) {
      const o = opts[active];
      o.classList.add('active');
      o.setAttribute('aria-selected', 'true');
      inputEl.setAttribute('aria-activedescendant', o.id);
      o.scrollIntoView({ block: 'nearest' });
    } else {
      active = -1;
      inputEl.removeAttribute('aria-activedescendant');
    }
  }

  // Rows are (re)built by several render functions, so annotate whatever is in the list after each change.
  function annotate() {
    options().forEach((li, i) => {
      li.setAttribute('role', 'option');
      if (!li.id) li.id = `${listEl.id || 'suggestions'}-option-${i}`;
      if (!li.hasAttribute('aria-selected')) li.setAttribute('aria-selected', 'false');
    });
    inputEl.setAttribute('aria-expanded', String(isOpen()));
    active = -1;
    inputEl.removeAttribute('aria-activedescendant');
  }
  new MutationObserver(annotate).observe(listEl, { childList: true, attributes: true, attributeFilter: ['class'] });

  inputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen()) {
      e.preventDefault();
      hideList();
      return;
    }
    if (!isOpen() || !['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter'].includes(e.key)) return;
    const opts = options();
    if (e.key === 'Enter') {
      if (active < 0 || !opts[active]) return; // nothing highlighted: Enter keeps its normal meaning in the search box
      e.preventDefault();
      e.stopImmediatePropagation(); // later keydown listeners (e.g. the secret-map keyword check) must not also act
      // Rows wire their click to the text span or to the row itself, depending on which renderer built them.
      (opts[active].querySelector('.result-text') || opts[active]).click();
      return;
    }
    if (e.key === 'Home' || e.key === 'End') {
      if (e.target.selectionStart !== e.target.value.length && e.target.selectionStart !== 0) return; // still editing text
    }
    e.preventDefault();
    highlight(moveIndex(active, e.key, opts.length));
  });
}
