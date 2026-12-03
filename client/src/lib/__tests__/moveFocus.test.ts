import { moveKey, refocusMove } from '../moveFocus';

const button = (key: string, disabled = false) => {
  const element = document.createElement('button');
  element.setAttribute('data-move-key', key);
  element.disabled = disabled;
  document.body.appendChild(element);
  return element;
};

describe('moveFocus', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    document.body.innerHTML = '';
  });
  afterEach(() => jest.useRealTimers());

  it('names a button by item and direction', () => {
    expect(moveKey('abc', -1)).toBe('abc:up');
    expect(moveKey('abc', 1)).toBe('abc:down');
  });

  it('puts focus back on the same button once the reorder dropped it', () => {
    const up = button('a:up');
    button('a:down');
    up.focus();
    refocusMove('a', -1);
    // The list re-renders and the browser drops focus from the moved node
    up.blur();
    jest.advanceTimersByTime(60);
    expect(document.activeElement).toBe(up);
  });

  it('focuses the other button when the item reached the end of the list', () => {
    const up = button('a:up', true);
    const down = button('a:down');
    refocusMove('a', -1);
    jest.advanceTimersByTime(60);
    expect(document.activeElement).toBe(down);
    expect(up).not.toBe(document.activeElement);
  });

  it('leaves focus alone when the person moved to something else', () => {
    const up = button('a:up');
    const other = document.createElement('input');
    document.body.appendChild(other);
    up.focus();
    refocusMove('a', -1);
    other.focus();
    jest.advanceTimersByTime(3500);
    expect(document.activeElement).toBe(other);
  });
});

describe('moveFocus with lists keyed by position', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    document.body.innerHTML = '';
  });
  afterEach(() => jest.useRealTimers());

  it('follows the item to its new place when focus stayed on the old place', () => {
    // Sprint at index 1 moved up: the row at index 1 kept its DOM node and its focused button
    const oldPlace = button('sprint-1:up');
    button('sprint-0:up', true);
    const newPlaceDown = button('sprint-0:down');
    oldPlace.focus();
    refocusMove('sprint-0', -1);
    jest.advanceTimersByTime(10);
    expect(document.activeElement).toBe(newPlaceDown);
  });

  it('moves off its own button once the move disabled it', () => {
    const up = button('a:up');
    const down = button('a:down');
    up.focus();
    refocusMove('a', -1);
    up.setAttribute('aria-disabled', 'true');
    jest.advanceTimersByTime(60);
    expect(document.activeElement).toBe(down);
  });
});
