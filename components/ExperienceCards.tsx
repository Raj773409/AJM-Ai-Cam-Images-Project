import { ArrowUpRight, Camera, ChevronRight } from "lucide-react";

const cards = [
  { photo: "m-candles", title: "Christmas Celebration", text: "Worship, joy and fellowship together.", href: "#celebration" },
  { photo: "m-ornaments", title: "Our Christmas Experience", text: "A celebration of love and hope.", href: "#about" }
];

/** The small photo cards along the bottom of the hero, and the Find Your Photos card that ends the row. */
export default function ExperienceCards() {
  return (
    <>
      {cards.map(({ photo, title, text, href }) => (
        <a className="hero-card exp" href={href} key={title}>
          <span className="exp-thumb"><img src={`/scenes/${photo}-900.webp`} alt="" loading="lazy" decoding="async" /></span>
          <span className="exp-body"><b>{title}</b>{text}</span>
          <span className="exp-go"><ChevronRight size={18} /></span>
        </a>
      ))}
      <a className="hero-card find-card" href="#find">
        <span className="find-icon"><Camera size={20} /></span>
        <b>Find Your Photos</b>
        <span>Discover and download your event photos.</span>
        <ArrowUpRight className="find-go" size={18} />
      </a>
    </>
  );
}
