// Focus handling for the app's panels, sheets and prompts, which are shown and hidden by toggling a `hidden` class.
// Watching that class means no open/close function has to change: when a dialog appears, focus moves onto it (so a
// screen reader announces it and Tab continues from inside it); when it goes away, focus returns to whatever opened it.
//
// Focus lands on the dialog itself, not its first control, on purpose: focusing a text field would pop up the phone's
// keyboard every time a panel opened. Tab then reaches the controls in order.

/**
 * Makes `el` behave as a modal dialog for assistive technology and keyboard users.
 * @param {HTMLElement} el      a dialog whose visibility is the absence of the `hidden` class
 * @param {{ label?: string, labelledBy?: string }} [names]  its accessible name
 */
export function manageDialogFocus(el, { label, labelledBy } = {}) {
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  if (labelledBy) el.setAttribute('aria-labelledby', labelledBy);
  else if (label) el.setAttribute('aria-label', label);
  if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1'); // focusable by script, not part of the Tab order

  let opener = null;
  let wasOpen = !el.classList.contains('hidden');
  new MutationObserver(() => {
    const isOpen = !el.classList.contains('hidden');
    if (isOpen === wasOpen) return;
    wasOpen = isOpen;
    if (isOpen) {
      opener = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
      // A timer, not requestAnimationFrame: focus() already forces the style recalculation it needs, and animation frames
      // never fire in a background tab, which would leave focus where it was.
      setTimeout(() => { if (!el.classList.contains('hidden')) el.focus({ preventScroll: true }); }, 0);
    } else {
      const target = opener;
      opener = null;
      if (target && target.isConnected && !target.closest('.hidden')) target.focus({ preventScroll: true });
    }
  }).observe(el, { attributes: true, attributeFilter: ['class'] });
}
