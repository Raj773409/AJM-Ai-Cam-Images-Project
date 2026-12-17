import { Camera } from "lucide-react";

/** A small floating Find My Photos button, shown between the hero and the photo chapter. */
export default function FloatingCTA({ show }: { show: boolean }) {
  return (
    <a className={`floating-cta ${show ? "is-on" : ""}`} href="#find" tabIndex={show ? 0 : -1} aria-hidden={!show}>
      <span><Camera size={18} /></span>
      Find My Photos
    </a>
  );
}
