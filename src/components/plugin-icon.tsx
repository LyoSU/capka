/**
 * App-Store-style square avatar for a plugin or skill: a monogram on a calm tint
 * derived from the name, so every item reads as a distinct "app".
 *
 * Deliberately NOT a remote favicon: the old version fetched
 * google.com/s2/favicons, which leaked every configured plugin/connector hostname
 * to Google on render and broke icons in offline/air-gapped deployments — both at
 * odds with a self-hosted, privacy-positioned product.
 */
export function PluginIcon({
  name,
  size = 40,
}: {
  name: string;
  size?: number;
}) {
  const px = `${size}px`;
  const radius = Math.round(size * 0.28);

  // Deterministic hue from the name → stable, calm pastel monogram.
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  const hue = hash % 360;
  const letter = (name.trim()[0] || "?").toUpperCase();

  return (
    <div
      aria-hidden
      // The hue rides in a custom property so the tint can follow the theme: a
      // light-only pastel read as a pale slab on the dark page.
      className="flex shrink-0 items-center justify-center border border-[oklch(0.86_0.05_var(--h))] bg-[oklch(0.93_0.04_var(--h))] font-medium text-[oklch(0.42_0.09_var(--h))] dark:border-[oklch(0.38_0.05_var(--h))] dark:bg-[oklch(0.30_0.05_var(--h))] dark:text-[oklch(0.86_0.08_var(--h))]"
      style={{
        width: px,
        height: px,
        borderRadius: radius,
        fontSize: size * 0.42,
        "--h": hue,
      } as React.CSSProperties}
    >
      {letter}
    </div>
  );
}
