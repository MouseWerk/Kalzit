import { useEllipsisTitle } from "./useEllipsisTitle";

/**
 * One line of text that its column may cut with an ellipsis: whole in its title while it is cut,
 * without a title while it fits. The class brings the cutting itself (`truncate` or the like);
 * with `lines`, a class that clamps it to a few lines (`line-clamp`), cut after the last.
 */
export function CutText({
  text,
  className,
  lines = false,
}: {
  text: string;
  className?: string;
  lines?: boolean;
}) {
  const cut = useEllipsisTitle<HTMLSpanElement>(text, { lines });
  return (
    <span ref={cut.ref} className={className} title={cut.title}>
      {text}
    </span>
  );
}
