import { Camera, Church, Home, Images, Info, Sparkles, Star } from "lucide-react";

const items = [
  { id: "home", label: "Home", icon: Home },
  { id: "story", label: "The Christmas Story", icon: Star },
  { id: "nativity", label: "The Nativity", icon: Sparkles },
  { id: "celebration", label: "The Celebration", icon: Church },
  { id: "memories", label: "Your Memories", icon: Images },
  { id: "find", label: "Find Your Photos", icon: Camera },
  { id: "about", label: "About", icon: Info }
];

/** The floating icon rail on the left: one button per chapter, with its name on hover. */
export default function FloatingSideNavigation({ active }: { active: string }) {
  const at = active === "contact" ? "about" : active;
  return (
    <nav className="rail" aria-label="Chapters">
      {items.map(({ id, label, icon: Icon }) => (
        <a key={id} href={`#${id}`} className={at === id ? "active" : undefined} aria-current={at === id ? "step" : undefined} aria-label={label}>
          <Icon size={18} />
          <span className="rail-tip">{label}</span>
        </a>
      ))}
    </nav>
  );
}
