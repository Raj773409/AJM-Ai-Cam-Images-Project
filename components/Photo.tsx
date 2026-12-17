/** Every photo in public/scenes comes in two widths: name-900.webp and name-1920.webp. */
export function Photo({ name, alt = "", sizes = "100vw", priority = false, className, small = false }: { name: string; alt?: string; sizes?: string; priority?: boolean; className?: string; /** Only the 900 px file. */ small?: boolean }) {
  const base = `/scenes/${name}`;
  return (
    <img
      className={className}
      alt={alt}
      src={small ? `${base}-900.webp` : `${base}-1920.webp`}
      srcSet={small ? undefined : `${base}-900.webp 900w, ${base}-1920.webp 1920w`}
      sizes={small ? undefined : sizes}
      loading={priority ? "eager" : "lazy"}
      decoding="async"
      fetchPriority={priority ? "high" : "low"}
    />
  );
}
