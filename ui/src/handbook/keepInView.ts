/**
 * Scrolls `list` just enough that `item` lies inside its visible part, without moving the page
 * (`scrollIntoView` would scroll every scrolling ancestor, the window included). "On this page"
 * uses it so that the section being read stays visible in a list longer than the window.
 */
export function keepInView(list: HTMLElement, item: HTMLElement): void {
  if (list.scrollHeight <= list.clientHeight) return;
  const box = list.getBoundingClientRect();
  const at = item.getBoundingClientRect();
  if (at.top < box.top) {
    list.scrollTop -= box.top - at.top;
  } else if (at.bottom > box.bottom) {
    list.scrollTop += at.bottom - box.bottom;
  }
}
