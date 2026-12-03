// Keeping keyboard focus on a "Move up / Move down" button after the list it belongs to reorders.
//
// React moves the DOM node of the item that changed place; the browser drops focus from a node that is moved, so a
// keyboard user pressing "Move up" twice would find focus on <body> (or outside a dialog) after the first press.
// Buttons carry `data-move-key` (see moveKey); after a move, refocusMove puts focus back on the same button of the
// moved item, or on its other button when the item reached an end of the list (the pressed one is then disabled).

export type MoveDirection = -1 | 1;

/** Value of a move button's `data-move-key` attribute: the item's stable id plus the direction. */
export const moveKey = (id: string, direction: MoveDirection): string => `${id}:${direction === -1 ? 'up' : 'down'}`;

const WAIT_MS = 3000;
const STEP_MS = 50;

const findButton = (id: string, direction: MoveDirection): HTMLButtonElement | null =>
  document.querySelector<HTMLButtonElement>(`[data-move-key="${moveKey(id, direction).replace(/["\\]/g, '\\$&')}"]`);

const isDisabled = (element: Element | null): boolean =>
  Boolean(element && ((element as HTMLButtonElement).disabled || element.getAttribute('aria-disabled') === 'true'));

const focusLost = (): boolean => !document.activeElement || document.activeElement === document.body;

/**
 * After moving the item `id` (its id once moved) in `direction`, returns focus to its move button as soon as the
 * reorder has dropped it. Waits up to 3 s for a move saved through the server; stops as soon as focus is placed or the
 * person focuses something else.
 */
export const refocusMove = (id: string, direction: MoveDirection): void => {
  const started = Date.now();
  const ownKeys = new Set([moveKey(id, -1), moveKey(id, 1)]);
  const tick = () => {
    const active = document.activeElement;
    const key = active?.getAttribute('data-move-key') ?? null;
    // Focus is on this item's own button: nothing to do yet (a move saved by the server may still re-render the list)
    const onOwnButton = key !== null && ownKeys.has(key) && !isDisabled(active);
    // Focus was dropped by the re-render, or stayed on the button at the item's old place (lists keyed by position)
    // or sits on a button that the move disabled (the item reached an end of the list)
    const misplaced = focusLost() || (key !== null && !onOwnButton);
    if (misplaced) {
      const same = findButton(id, direction);
      const target = same && !isDisabled(same) ? same : findButton(id, direction === -1 ? 1 : -1);
      if (target && target !== active) {
        target.focus();
        return;
      }
    } else if (!onOwnButton) {
      return; // the person moved on to something else
    }
    if (Date.now() - started < WAIT_MS) window.setTimeout(tick, STEP_MS);
  };
  window.setTimeout(tick, 0);
};
