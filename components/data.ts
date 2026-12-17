/** Site copy and photo lists. Photo names refer to public/scenes/<name>-900.webp and -1920.webp. */

export const navItems = [
  ["story", "Story"],
  ["celebration", "Celebration"],
  ["memories", "Memories"],
  ["about", "About"],
  ["contact", "Contact"]
] as const;

export type Memory = { photo: string; title: string; place: string; tag: string; shape?: "tall" | "wide" | "square" };

/** The gallery in "Your memories". Replace with event photos when they are approved. */
export const memories: Memory[] = [
  { photo: "m-family", title: "Around the tree", place: "Family night", tag: "Family", shape: "tall" },
  { photo: "m-candles", title: "Candlelight", place: "Christmas Eve worship", tag: "Worship", shape: "wide" },
  { photo: "m-ornaments", title: "Red and gold", place: "Decorating the hall", tag: "Decor", shape: "square" },
  { photo: "m-choir", title: "Carols together", place: "Choir night", tag: "Music", shape: "tall" },
  { photo: "m-lights", title: "A street of lights", place: "Christmas walk", tag: "Outdoors", shape: "wide" },
  { photo: "m-gifts", title: "Gifts for everyone", place: "Children's corner", tag: "Joy", shape: "square" },
  { photo: "m-sparkler", title: "One small spark", place: "Christmas night", tag: "Celebration", shape: "tall" },
  { photo: "m-tree", title: "The great tree", place: "Fellowship hall", tag: "Lights", shape: "wide" }
];

/** The hero's featured-memory card shows these, one at a time. */
export const featured = memories.slice(0, 5);
