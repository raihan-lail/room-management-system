const TOOLTIP_WIDTH = 264;
const TOOLTIP_GAP = 10;
const TOOLTIP_MARGIN = 8;

/*
 * Places a fixed tooltip near an anchor box.
 * It flips below the anchor when there is not
 * enough room above and is clamped inside the
 * viewport horizontally.
 */
export function getTooltipPosition(anchorBox, box) {
  const width = box.width || TOOLTIP_WIDTH;
  const height = box.height;

  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;

  const roomAbove = anchorBox.top - TOOLTIP_GAP - height;
  const placement = roomAbove >= TOOLTIP_MARGIN ? "top" : "bottom";

  const top = Math.min(
    Math.max(
      placement === "top" ? roomAbove : anchorBox.bottom + TOOLTIP_GAP,
      TOOLTIP_MARGIN,
    ),
    Math.max(TOOLTIP_MARGIN, viewportHeight - height - TOOLTIP_MARGIN),
  );

  const centered = anchorBox.left + anchorBox.width / 2 - width / 2;
  const left = Math.min(
    Math.max(centered, TOOLTIP_MARGIN),
    Math.max(TOOLTIP_MARGIN, viewportWidth - width - TOOLTIP_MARGIN),
  );

  const arrowCenter = anchorBox.left + anchorBox.width / 2 - left;
  const arrowLeft = Math.min(
    Math.max(arrowCenter, 16),
    Math.max(16, width - 16),
  );

  return { left, top, placement, arrowLeft };
}
