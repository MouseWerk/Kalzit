import { placeUnderButton, tokenPx } from "../../components/menuPlacement";

/**
 * Under the button, its right edge on the button's, moved sideways to stay inside the window (a
 * button near the left edge would push it out on the left); above the button when there is more
 * room there. On a phone across the width (toolbar.css).
 */
export function placePopover(button: HTMLElement | null, popover: HTMLElement | null) {
  if (button === null || popover === null) {
    return;
  }
  const box = button.getBoundingClientRect();
  const { width } = popover.getBoundingClientRect();
  // The whole content's height, not what an earlier limit lets show.
  const height = popover.scrollHeight + popover.offsetHeight - popover.clientHeight;
  const place = placeUnderButton(
    box,
    { width, height },
    {
      width: document.documentElement.clientWidth || window.innerWidth,
      height: document.documentElement.clientHeight || window.innerHeight,
    },
    tokenPx(popover, "--space-4"),
    tokenPx(popover, "--space-1"),
  );
  popover.style.setProperty("--popover-left", `${place.left}px`);
  popover.style.setProperty("--popover-top", place.top === undefined ? "auto" : `${place.top}px`);
  popover.style.setProperty(
    "--popover-bottom",
    place.bottom === undefined ? "auto" : `${place.bottom}px`,
  );
  popover.style.setProperty("--popover-max", `${place.maxHeight}px`);
}
