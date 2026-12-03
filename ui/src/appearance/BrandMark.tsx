import { useState } from "react";
import { Icon } from "../components/Icon";
import { withBase } from "../lib/basePath";
import { useBrand } from "./brand";
import { type LogoTone, measureTone } from "./logoTone";
import "./appearance.css";

/**
 * An uploaded logo on its tile (an element with the class `brand-tile`): scaled to fit the tile
 * whatever its size and aspect ratio, and marked with its tone, so a mark that would vanish on the
 * tile gets a plate behind it (appearance.css).
 */
export function LogoImage({
  src,
  alt,
  onError,
}: {
  /** The logo's same-origin URL, base path included. */
  src: string;
  alt: string;
  onError?: () => void;
}) {
  const [tone, setTone] = useState<{ src: string; tone: LogoTone | null } | null>(null);
  return (
    <img
      className="brand-mark__img"
      src={src}
      alt={alt}
      decoding="async"
      data-tone={tone?.src === src ? (tone.tone ?? undefined) : undefined}
      onLoad={(event) => setTone({ src, tone: measureTone(event.currentTarget) })}
      onError={onError}
    />
  );
}

/**
 * The logo an admin uploaded, or the Kalzit mark (also when the logo cannot be loaded).
 * Decorative: the product or organization name next to it carries the meaning.
 */
export function BrandMark() {
  const { logoUrl } = useBrand();
  const [failed, setFailed] = useState<string | null>(null);
  if (logoUrl === null || failed === logoUrl) {
    return <Icon name="logo" />;
  }
  return <LogoImage src={withBase(logoUrl)} alt="" onError={() => setFailed(logoUrl)} />;
}
