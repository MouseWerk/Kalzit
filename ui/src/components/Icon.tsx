import { useEffect, useRef, useState } from "react";

/**
 * Kalzit's own icons, in the facet language of board Icons.dc.html: line drawings on a 24 px grid
 * in the current text color, with the geometry of the calcite mark (octagons instead of circles,
 * corners cut at 45 degrees, rhombi for nodes and knobs). Where an icon has a surface, one facet
 * is tinted with the text color at --icon-facet-opacity; controls stay pure line. Decorative by
 * default: the text next to an icon carries the meaning, so screen readers skip it.
 *
 * Crisp at 16 px (board KitCss087.dc.html, frames 15 and 16): there the 1.5 unit stroke is one
 * pixel wide, so every horizontal and vertical stroke lies on 0.75 + 1.5k (3.75, 5.25, ...,
 * 20.25), the middles of the pixels, and none on 12, which straddles two. An icon with a mark on
 * its very middle (the bar of `alert`, the shaft of `minus`) is drawn about 11.25 instead and
 * turns about that point (PIXEL_ORIGINS).
 * Closed shapes cut their corners at 45 degrees, mostly by 1.5. Icon.test.tsx holds all of it.
 */
const PATHS = {
  // The Kalzit mark from the website: a calcite rhombohedron, three visible faces.
  logo: "M3.1 8.25 7.6 3.95l11.5-2 1.8 13.6-4 4.4L5.6 22.05ZM3.1 8.25 14.6 6.35l2.3 13.6M14.6 6.35l4.5-4.4",
  // Start: a house, its door the lit facet.
  home: "M3.5 10.5L12 3.5L20.5 10.5M5.25 9V18.75L6.75 20.25H17.25L18.75 18.75V9M9.75 20.25V15.75L11.25 14.25H12.75L14.25 15.75V20.25",
  // Tiles with one cut corner; the small tile catches the light.
  dashboards:
    "M3.75 3.75H9L11.25 6V12.75H3.75zM12.75 3.75H18L20.25 6V9.75H12.75zM12.75 11.25H18L20.25 13.5V20.25H12.75zM3.75 14.25H9L11.25 16.5V20.25H3.75z",
  // A compass in an octagon: Explore is finding your way through data, not a search box.
  explore:
    "M15.75 3.75L20.25 8.25V15.75L15.75 20.25H8.25L3.75 15.75V8.25L8.25 3.75zM15.75 8.25L13.2 13.2L8.25 15.75L10.8 10.8z",
  // An octagonal lens, its handle and a glint of light on the glass.
  search: "M12 3.75L15.75 7.5V12L12 15.75H7.5L3.75 12V7.5L7.5 3.75zM14.6 14.6L20.25 20.25",
  // A hexagonal column of stacked layers; its top face is the facet.
  dataSources:
    "M5.25 6.5L12 3.5L18.75 6.5L12 9.5zM5.25 6.5V17.5L12 20.5L18.75 17.5V6.5M5.25 12L12 15L18.75 12",
  check: "M5 12.5 10 17.5 19 7",
  alert:
    "M14.25 3.75L18.75 8.25V14.25L14.25 18.75H8.25L3.75 14.25V8.25L8.25 3.75zM11.25 7.25V12.25M11.25 15.5V15.75",
  // A warning: a triangle with an exclamation mark (an error is the octagon, alert).
  warning: "M11.25 3.75L18.75 18.75H3.75zM11.25 8.5V13.25M11.25 16V16.25",
  signOut:
    "M9.75 18.75H5.25L3.75 17.25V5.25L5.25 3.75H9.75M14.25 15.75L18.75 11.25L14.25 6.75M18.75 11.25H9",
  lock: "M8.25 9.75H15.75L17.25 11.25V18.75L15.75 20.25H8.25L6.75 18.75V11.25zM8.25 9.75V5.25L9.75 3.75H14.25L15.75 5.25V9.75",
  // A person with a key: a passkey (the second factor).
  passkey:
    "M9.75 3.75L12.75 5.5V9L9.75 10.75L6.75 9V5.5zM3.75 19.25L5.25 15L7.5 12.75H12L13 13.5M17.25 11.25L19.75 13.75L17.25 16.25L14.75 13.75zM17.25 16.25V20.25M17.25 18.75H18.85",
  // A phone: the authenticator app.
  phone: "M8.25 3.75H15.75L17.25 5.25V18.75L15.75 20.25H8.25L6.75 18.75V5.25zM11 17.25H13",
  chevron: "M9 6.5 14.5 12 9 17.5",
  back: "M15 6.5 9.5 12l5.5 5.5",
  sidebar: "M6.75 5.25H17.25L18.75 6.75V17.25L17.25 18.75H6.75L5.25 17.25V6.75zM9.75 5.25V18.75",
  star: "M12 3.5l2.6 5.3 5.9.85-4.25 4.15 1 5.85L12 16.9l-5.25 2.75 1-5.85L3.5 9.65l5.9-.85z",
  starFilled: "M12 3.5l2.6 5.3 5.9.85-4.25 4.15 1 5.85L12 16.9l-5.25 2.75 1-5.85L3.5 9.65l5.9-.85z",
  // Shafts on pixel centres at 16 px (11.25 units: 7.5 px, 15 px at 2x), so they stay crisp, and
  // arms of equal length around that point, which is also the point the quarter turn rotates
  // about (PIXEL_ORIGINS). Shafts at 11.25 on arms from 5 to 19 looked lopsided and jumped
  // sideways as they turned about 12,12; shafts at 12 straddle two pixels and blur.
  plus: "M11.25 4.5v13.5M4.5 11.25h13.5",
  // A push pin: the head, the collar and the needle.
  pin: "M7.5 3.75H15M8.25 3.75V9L5.25 12.75H17.25L14.25 9V3.75M11.25 12.75V18.75",
  arrowUp: "M11.25 18V4.5M5.25 10.5l6-6 6 6",
  arrowDown: "M11.25 4.5V18M5.25 12l6 6 6-6",
  keyboard:
    "M5.25 6.75H18.75L20.25 8.25V15.75L18.75 17.25H5.25L3.75 15.75V8.25zM7 9.75H7.01M10 9.75H10.01M13 9.75H13.01M16 9.75H16.01M8 14.25H16",
  // Themes and languages: sun, moon, an octagon split in two shades, a globe.
  sun: "M12.75 8.25L14.25 9.75V12.75L12.75 14.25H9.75L8.25 12.75V9.75L9.75 8.25zM11.25 3.5V5M11.25 17.5V19M3.5 11.25H5M17.5 11.25H19M5.75 5.75L6.75 6.75M15.75 15.75L16.75 16.75M16.75 5.75L15.75 6.75M6.75 15.75L5.75 16.75",
  moon: "M8.25 3.75L3.75 8.25V15.75L8.25 20.25H15.75L20.25 15.75L13.75 14L11 11.25L9.75 7z",
  contrast: "M15.75 3.75L20.25 8.25V15.75L15.75 20.25H8.25L3.75 15.75V8.25L8.25 3.75z",
  globe:
    "M14.25 3.75L18.75 8.25V14.25L14.25 18.75H8.25L3.75 14.25V8.25L8.25 3.75zM3.75 11.25H18.75M11.25 3.75L14.25 7.5V15L11.25 18.75L8.25 15V7.5z",
  // Opens a menu that lists choices above and below: two chevrons, one up, one down.
  chevronUpDown: "M8.5 9.5 12 6l3.5 3.5M8.5 14.5 12 18l3.5-3.5",
  close: "M6.5 6.5l11 11M17.5 6.5l-11 11",
  // A menu of more actions: three small rhombi in a row.
  more: "M6 10.75L7.25 12L6 13.25L4.75 12zM12 10.75L13.25 12L12 13.25L10.75 12zM18 10.75L19.25 12L18 13.25L16.75 12z",
  edit: "M5.25 18.75H8.75L19.25 8.25L15.75 4.75L5.25 15.25zM13.75 6.75L17.25 10.25",
  members:
    "M9 4L12.75 5.75V9.25L9 11L5.25 9.25V5.75zM3.5 20L4.75 16L7 14.25H11L13.25 16L14.5 20M15.5 4.5L17.25 6V9.5L15.5 11M17.5 14.5L19.5 16L20.25 20",
  activity: "M3.5 12.75H7.5L10 5.25L14 18.75L16.5 12.75H20.5",
  checklist:
    "M10.5 6.75H19.5M10.5 12.75H19.5M10.5 18.75H19.5M4.5 6.75L5.75 8L8 5.75M4.5 12.75L5.75 14L8 11.75",
  folder:
    "M3.75 6.75L5.25 5.25H9L10.5 6.75H18.75L20.25 8.25V17.25L18.75 18.75H5.25L3.75 17.25zM3.75 9.75H20.25",
  // Show and hide a password; the caps-lock warning next to a password field.
  eye: "M3 12L7.5 6.75H16.5L21 12L16.5 17.25H7.5zM12 9L15 12L12 15L9 12z",
  eyeOff: "M3 12L7.5 6.75H16.5L21 12L16.5 17.25H7.5zM12 9L15 12L12 15L9 12zM4 4L20 20",
  capsLock:
    "M12 4.5L5.25 11.25H7.5L8.25 12V14.25L9.75 15.75H14.25L15.75 14.25V12L16.5 11.25H18.75zM8.25 18.75H15.75",
  chevronDown: "M6.5 9.5 12 15l5.5-5.5",
  zoomIn:
    "M12 3.75L15.75 7.5V12L12 15.75H7.5L3.75 12V7.5L7.5 3.75zM14.6 14.6L20.25 20.25M6.75 9.75H12.75M9.75 6.75V12.75",
  zoomOut:
    "M12 3.75L15.75 7.5V12L12 15.75H7.5L3.75 12V7.5L7.5 3.75zM14.6 14.6L20.25 20.25M6.75 9.75H12.75",
  share:
    "M6 9.5L8.5 12L6 14.5L3.5 12zM18 3.5L20.5 6L18 8.5L15.5 6zM18 15.5L20.5 18L18 20.5L15.5 18zM8.5 12l7-6M8.5 12l7 6",
  screen:
    "M5.25 3.75H17.25L18.75 5.25V12.75L17.25 14.25H5.25L3.75 12.75V5.25zM8.25 18.75H14.25M11.25 14.25V18.75",
  expand: "M5.25 9V5.25H9M15 5.25H18.75V9M18.75 15V18.75H15M9 18.75H5.25V15",
  history:
    "M3.75 14.25L8.25 18.75H14.25L18.75 14.25V8.25L14.25 3.75H8.25L3.75 8.25M8.25 8.25H3.75V3.75M11.25 7.5V11.25L14 13.25",
  // A bell: alerting. Struck through, a silence.
  bell: "M6.75 15V11L8.5 6.5L12 4.5L15.5 6.5L17.25 11V15L19.5 17.25H4.5zM10.5 20.25H13.5",
  bellOff:
    "M6.75 15V11L8.5 6.5L12 4.5L15.5 6.5L17.25 11V15L19.5 17.25H4.5zM10.5 20.25H13.5M4.5 4.5L19.5 19.5",
  trash:
    "M4.5 6.75H19.5M9.75 6.75V5.25L11.25 3.75H12.75L14.25 5.25V6.75M6.25 6.75L7.5 20.25H16.5L17.75 6.75M9.75 10.5V16.5M14.25 10.5V16.5",
  copy: "M9.75 8.25H17.25L18.75 9.75V17.25L17.25 18.75H9.75L8.25 17.25V9.75zM15.75 8.25V6.75L14.25 5.25H6.75L5.25 6.75V14.25L6.75 15.75H8.25",
  paste:
    "M8.25 5.25H6.75L5.25 6.75V18.75L6.75 20.25H17.25L18.75 18.75V6.75L17.25 5.25H15.75M10.5 3.75H13.5L14.25 4.5V6L13.5 6.75H10.5L9.75 6V4.5z",
  calendar:
    "M6.75 6.75H17.25L18.75 8.25V18.75L17.25 20.25H6.75L5.25 18.75V8.25zM5.25 9.75H18.75M8.25 3.5V7.5M15.75 3.5V7.5",
  code: "M9 7 4.5 12 9 17M15 7l4.5 5-4.5 5",
  rows: "M6.75 3.75H17.25L18.75 5.25V6.75L17.25 8.25H6.75L5.25 6.75V5.25zM5.25 11.25H18.75M5.25 15.75H18.75M5.25 20.25H18.75",
  library:
    "M4.5 5.25H6L6.75 6V18L6 18.75H4.5L3.75 18V6zM9 5.25H10.5L11.25 6V18L10.5 18.75H9L8.25 18V6zM13.75 6L17.15 5.25L19.75 18L16.35 18.75z",
  plusSquare:
    "M6.75 5.25H15.75L17.25 6.75V15.75L15.75 17.25H6.75L5.25 15.75V6.75zM11.25 8.25V14.25M8.25 11.25H14.25",
  barChart: "M5.25 19.5V11M9.75 19.5V5.5M14.25 19.5V9M18.75 19.5V13",
  table:
    "M6.75 5.25H17.25L18.75 6.75V17.25L17.25 18.75H6.75L5.25 17.25V6.75zM5.25 9.75H18.75M5.25 14.25H18.75M9.75 9.75V18.75",
  gauge: "M3.75 17.25V11.25L8.25 6.75H15.75L20.25 11.25V17.25M12 17.25L16.5 11.25",
  pie: "M14.25 3.75L18.75 8.25V14.25L14.25 18.75H8.25L3.75 14.25V8.25L8.25 3.75zM11.25 3.75V11.25H18.75",
  network:
    "M8.5 7 15.5 6M6 9.5 12 15.5M18 8.5 12 15.5M6 4.5L8.5 7L6 9.5L3.5 7zM18 3.5L20.5 6L18 8.5L15.5 6zM12 15.5L14.5 18L12 20.5L9.5 18z",
  stat: "M5 17.25H19M6.75 13.5V6.75L5.5 7.5M11 6.75H15L11.5 13.5",
  text: "M4.5 6.75H18M4.5 11.25H18M4.5 15.75H12.75",
  filter: "M4.5 5.25H19.5L14.25 12V17.25L9.75 19.5V12z",
  flag: "M6.75 20.5V4M6.75 5.25H17.25L14.25 9L17.25 12.75H6.75",
  // Two links of a chain on a diagonal, their round ends cut into facets.
  link: "M10.5 13.5L11.25 14.25H14.25L20.25 8.25V6L18 3.75H14.25L12.75 5.25M13.5 10.5L12.75 9.75H9.75L3.75 15.75V18L6 20.25H9.75L11.25 18.75",
  help: "M14.25 3.75L18.75 8.25V14.25L14.25 18.75H8.25L3.75 14.25V8.25L8.25 3.75zM8.25 9.75V8.25L9.75 6.75H12.75L14.25 8.25V9.75L11.25 12.75V13.5M11.25 15.75V16",
  // Settings: three continuous tracks with filled rhombic knobs (FILLS).
  settings: "M3.75 5.25H18.75M3.75 11.25H18.75M3.75 17.25H18.75",
  // Updates: download and upload a package, look again, plan for later, a verified signature.
  download: "M11.25 3.75V14.25M6.75 9.75L11.25 14.25L15.75 9.75M4.5 18.75H18",
  // A floppy disk: saving, as in every editor.
  save: "M6.75 3.75H15.75L18.75 6.75V18.75L17.25 20.25H6.75L5.25 18.75V5.25zM8.25 3.75V6.75L9.75 8.25H12.75L14.25 6.75V3.75M8.25 20.25V15.75L9.75 14.25H14.25L15.75 15.75V20.25",
  upload: "M11.25 14.25V3.75M6.75 8.25L11.25 3.75L15.75 8.25M4.5 18.75H18",
  refresh:
    "M20.25 15.75L15.75 20.25H8.25L3.75 15.75V8.25L8.25 3.75H15.75L20.25 8.25M15.75 8.25H20.25V3.75",
  clock:
    "M14.25 3.75L18.75 8.25V14.25L14.25 18.75H8.25L3.75 14.25V8.25L8.25 3.75zM11.25 7.5V11.25L14 13.25",
  shieldCheck: "M12 3L18.75 6V12L17 17.25L12 21L7 17.25L5.25 12V6zM9 12L11.25 14.25L15.5 10",
  external: "M6.75 17.25L17.25 6.75M8.25 6.75H17.25V15.75",
  // Forward in a flow (Next, Open), a file, a terminal and a log of lines (where the setup code
  // is).
  arrowRight: "M4.5 11.25H18M12 5.25l6 6-6 6",
  // The left arrow key on a key cap.
  arrowLeft: "M18 11.25H4.5M10.5 5.25l-6 6 6 6",
  file: "M8.25 3.75H14.25L17.25 6.75V18.75L15.75 20.25H8.25L6.75 18.75V5.25zM14.25 3.75V6.75H17.25M9.75 11.25H14.25M9.75 15.75H14.25",
  terminal:
    "M5.25 5.25H18.75L20.25 6.75V17.25L18.75 18.75H5.25L3.75 17.25V6.75zM7 9.5L10 12L7 14.5M12 14.25H17",
  log: "M3.75 6.75H18.75M3.75 11.25H18.75M3.75 15.75H13.5",
  // AI entry points (neutral, never in the accent color). "Fragen": a speech bubble with the AI
  // spark inside.
  ask: "M7.5 3.75H16.5L20.25 7.5V13.5L16.5 17.25H10.5L5 20.25L5.75 16.5L3.75 13.5V7.5zM12 7.5L12.9 9.6L15 10.5L12.9 11.4L12 13.5L11.1 11.4L9 10.5L11.1 9.6z",
  sparkle:
    "M10.25 4l1.6 4.4 4.4 1.6-4.4 1.6-1.6 4.4-1.6-4.4-4.4-1.6 4.4-1.6zM16.75 14l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z",
  // Controls that were text characters before: a minus, a sort direction and a drag handle.
  minus: "M4.5 11.25h13.5",
  chevronUp: "M6.5 14.5 12 9l5.5 5.5",
  // Shift the time range a step back or forward (the dashboard toolbar, board Main).
  chevronsLeft: "M11.5 6.5 6 12l5.5 5.5M18 6.5 12.5 12l5.5 5.5",
  chevronsRight: "M6 6.5 11.5 12 6 17.5M12.5 6.5 18 12l-5.5 5.5",
  // About this item: the dashboard's details (board Main), not help.
  info: "M14.25 3.75L18.75 8.25V14.25L14.25 18.75H8.25L3.75 14.25V8.25L8.25 3.75zM9.75 9.75H11.25V15.75M9 15.75H13.5M11.25 6.75V7",
  grip: "M9 4.9L10.1 6L9 7.1L7.9 6zM15 4.9L16.1 6L15 7.1L13.9 6zM9 10.9L10.1 12L9 13.1L7.9 12zM15 10.9L16.1 12L15 13.1L13.9 12zM9 16.9L10.1 18L9 19.1L7.9 18zM15 16.9L16.1 18L15 19.1L13.9 18z",
  // Families of data sources without a logo (features/datasources/kindMarks.tsx). Braces: documents
  // with nested fields.
  documents:
    "M9 5.25H7.5L6.75 6V10L4.5 12L6.75 14V18L7.5 18.75H9M15 5.25H16.5L17.25 6V10L19.5 12L17.25 14V18L16.5 18.75H15",
  // Lines of text and a lens: an index to search.
  searchIndex:
    "M3.75 5.25H13.75M3.75 9.75H9.75M3.75 14.25H7.75M16.5 9.75L18.75 12V13.5L16.5 15.75H15L12.75 13.5V12L15 9.75zM17.75 15.5L20.25 18",
  // A file holding a table: a database in one file.
  fileTable:
    "M6.75 3.75H14.25L17.25 6.75V17.25L15.75 18.75H6.75L5.25 17.25V5.25zM14.25 3.75V6.75H17.25M9 9.75H13.5L14.25 10.5V15L13.5 15.75H9L8.25 15V10.5zM8.25 12.75H14.25M11.25 9.75V15.75",
  // A puzzle piece: what a plugin adds.
  plugin:
    "M5.25 6.75H7.5L8.25 6V5.25L9.75 3.75H11.25L12.75 5.25V6L13.5 6.75H15.75L17.25 8.25V10.5L18 11.25H18.75L20.25 12.75V14.25L18.75 15.75H18L17.25 16.5V18.75L15.75 20.25H5.25L3.75 18.75V8.25z",
  // A service account: a small robot.
  robot:
    "M6.75 9.75H15.75L17.25 11.25V17.25L15.75 18.75H6.75L5.25 17.25V11.25zM11.25 3.75V9.75M8.25 14.25H8.26M14.25 14.25H14.26M3.75 13.5V15.75M18.75 13.5V15.75",
  // The tools on a graph's canvas: the pointer, a rectangle and a lasso to select with, and the two
  // arrows of its history.
  pointer: "M6.5 4l11 6.5-4.75 1.5 2.75 6-2.5 1.2-2.75-6L7 16.5z",
  selectRect:
    "M5.25 8.25V6.75L6.75 5.25H8.25M10.5 5.25H13.5M15.75 5.25H17.25L18.75 6.75V8.25M18.75 10.5V13.5M18.75 15.75V17.25L17.25 18.75H15.75M13.5 18.75H10.5M8.25 18.75H6.75L5.25 17.25V15.75M5.25 13.5V10.5",
  // A rope: a tilted loop, dashed like the rectangle, and the rope with its knot.
  lasso:
    "M19.3 7.88 17.52 10.23M15.82 11.53 12.49 13.08M10.41 13.55 7.47 13.4M6.21 12.76 5.39 10.99M5.7 9.62 7.48 7.27M9.18 5.97 12.51 4.42M14.59 3.95 17.53 4.1M18.79 4.74 19.61 6.51M7.5 13.9 8 17.5M8 17.5L9.5 19L8 20.5L6.5 19z",
  undo: "M9 5.75L5 9.75L9 13.75M5 9.75H15.75L18.75 12.75V15.75L15.75 18.75H10.5",
  redo: "M15 5.75L19 9.75L15 13.75M19 9.75H8.25L5.25 12.75V15.75L8.25 18.75H13.5",
  // A painter's palette: the style rules of a graph panel.
  palette:
    "M8.25 3.75H15.75L20.25 8.25V11.25L18.75 12.75H17.25L15.75 14.25V15.75L17.25 17.25L14.25 20.25H8.25L3.75 15.75V8.25zM6.75 11.25H6.76M9.75 8.25H9.76M14.25 8.25H14.26",
  // One person: a faceted head and shoulders.
  user: "M12 4.25L15.75 6.12V9.88L12 11.75L8.25 9.88V6.12zM5 20.5L6.75 15.75H17.25L19 20.5",
  mail: "M5.25 5.25H18.75L20.25 6.75V17.25L18.75 18.75H5.25L3.75 17.25V6.75zM3.75 7.5L12 13L20.25 7.5",
  cloud:
    "M5.25 17.25H18.75L20.25 15.75V12.75L18.75 11.25H17.25L12.75 6.75H9.75L6.75 9.75H6L3.75 12V15.75z",
  folderOpen:
    "M3.75 18.75V6.75L5.25 5.25H9L10.5 6.75H17.25L18.75 8.25V11.25M3.75 18.75L6 11.25H20.25L18 18.75z",
  key: "M9 6L14.25 11.25L9 16.5L3.75 11.25zM14.25 11.25H18.75M15.75 11.25V14.25M18.75 11.25V13.5",
  server:
    "M5.25 5.25H18.75L20.25 6.75V9.75L18.75 11.25H5.25L3.75 9.75V6.75zM5.25 12.75H18.75L20.25 14.25V17.25L18.75 18.75H5.25L3.75 17.25V14.25zM7.5 8.25H7.51M7.5 15.75H7.51",
  // A calendar with a clock: something that runs on a schedule.
  schedule:
    "M10.5 18.75H5.25L3.75 17.25V6.75L5.25 5.25H17.25L18.75 6.75V11.25M3.75 9.75H18.75M8.25 3.75V6.75M14.25 3.75V6.75M18 12.75L20.25 15V18L18 20.25H15L12.75 18V15L15 12.75zM15 15L16.5 16.5L18.5 15.5",
  // A call that goes out: from the source rhombus along a hook into its target.
  webhook:
    "M6.5 4.5L8.75 6.75L6.5 9L4.25 6.75zM8.75 6.75H13.5L17.25 10.5V13.25M15.25 11.25L17.25 13.25L19.25 11.25M17.25 15.25L19.5 17.5L17.25 19.75L15 17.5z",
  // A conversation in a chat tool (Slack, Teams): a bubble with lines.
  channel:
    "M5.25 5.25H18.75L20.25 6.75V14.25L18.75 15.75H12L8.25 19.5V17.25L6.75 15.75H5.25L3.75 14.25V6.75zM8.25 9.75H15.75M8.25 12.75H12.75",
  report:
    "M6.75 3.75H14.25L17.25 6.75V17.25L15.75 18.75H6.75L5.25 17.25V5.25zM14.25 3.75V6.75H17.25M8.25 15.75V12.75M11.25 15.75V9.75M14.25 15.75V14.25",
  mapPin: "M12 21L6.75 13.5V9L8.5 5.5L12 3.5L15.5 5.5L17.25 9V13.5zM12 7L14 9L12 11L10 9z",
  layers: "M12 4l8 4-8 4-8-4zM4 12l8 4 8-4M4 16l8 4 8-4",
  // The overview of a drawing: a frame with cut corners and the visible part lit inside it.
  minimap:
    "M5.25 5.25H18.75L20.25 6.75V17.25L18.75 18.75H5.25L3.75 17.25V6.75zM9 8.25H12L12.75 9V12L12 12.75H9L8.25 12V9z",
  // A series that goes on as a dashed guess.
  forecast: "M4 16L8 11.5L11 14L13.5 10.5M15.25 8.75L16.5 7.5M18.25 5.75L19.5 4.5M4 18.75H20",
  // Points along a baseline and one far above them.
  outlier:
    "M6 15.75H6.01M9 14.25H9.01M12 14.25H12.01M15 12.75H15.01M18 4.5L20.5 7L18 9.5L15.5 7zM4 18.75H20",
  // Tabs: the raised current tab is lit, a lower one beside it, an open body below the baseline.
  tab: "M3.5 9.75H20.5M5.25 9.75V17.25L6.75 18.75H17.25L18.75 17.25V9.75M5.25 9.75V6.75L6.75 5.25H9.75L11.25 6.75V9.75M14.25 9.75V9L15 8.25H18L18.75 9V9.75",
} as const;

export type IconName = keyof typeof PATHS;

/** Every icon's name, for the tests that keep the set in one style. */
export const ICON_NAMES = Object.keys(PATHS) as readonly IconName[];

/** Whether a string from data (a JSON file, a plugin manifest) names an icon of the set. */
export function isIconName(value: string): value is IconName {
  return Object.hasOwn(PATHS, value);
}

/** The outline of an icon, on the 24 px grid. */
export function iconPath(name: IconName): string {
  return PATHS[name];
}

/** The Kalzit mark alone, for drawings that need it at another stroke (the sign-in backdrop). */
export const LOGO_PATH: string = PATHS.logo;

/** Icons drawn filled instead of outlined (the starred state of a star). */
const FILLED: ReadonlySet<IconName> = new Set<IconName>(["starFilled"]);

/**
 * Parts drawn filled on top of the outline, in the same color: the dark half of the contrast
 * octagon, the knobs of the settings sliders. The outline keeps its stroke, so the filled parts
 * line up with the rest of the icon.
 */
const FILLS: Partial<Record<IconName, readonly string[]>> = {
  contrast: ["M12 3.75H15.75L20.25 8.25V15.75L15.75 20.25H12z"],
  settings: [
    "M14.25 3 16.5 5.25 14.25 7.5 12 5.25z",
    "M8.25 9 10.5 11.25 8.25 13.5 6 11.25z",
    "M12.75 15 15 17.25 12.75 19.5 10.5 17.25z",
  ],
};

/**
 * The lit facet of an icon with a surface: one face, tinted with the text color (components.css,
 * --icon-facet-opacity). It is gone in the contrast theme and with forced colors, so no meaning
 * rests on it.
 */
const FACETS: Partial<Record<IconName, string>> = {
  minimap: "M9 8.25H12L12.75 9V12L12 12.75H9L8.25 12V9z",
  home: "M11.25 14.25H12.75L14.25 15.75V20.25H9.75V15.75z",
  dashboards: "M12.75 3.75H18L20.25 6V9.75H12.75z",
  explore: "M15.75 8.25 13.2 13.2 10.8 10.8z",
  search: "M6.75 8.5L8.5 6.75H10.5L6.75 10.5z",
  dataSources: "M5.25 6.5L12 3.5L18.75 6.5L12 9.5z",
  lock: "M8.25 9.75H15.75L17.25 11.25V18.75L15.75 20.25H8.25L6.75 18.75V11.25z",
  passkey: "M9.75 3.75L6.75 5.5V9L9.75 10.75z",
  phone: "M8.25 3.75H15.75L17.25 5.25V6H6.75V5.25z",
  sidebar: "M6.75 5.25H9.75V18.75H6.75L5.25 17.25V6.75z",
  pin: "M8.25 9L5.25 12.75H17.25L14.25 9z",
  keyboard: "M5.25 6.75H18.75L20.25 8.25V8.5H3.75V8.25z",
  edit: "M5.25 15.25L8.75 18.75H5.25z",
  members: "M9 4L5.25 5.75V9.25L9 11z",
  folder: "M3.75 6.75L5.25 5.25H9L10.5 6.75H18.75L20.25 8.25V9.75H3.75z",
  eye: "M12 9L15 12L12 15L9 12z",
  share: "M6 9.5L8.5 12L6 14.5L3.5 12z",
  screen: "M5.25 3.75H11.25L3.75 11.25V5.25z",
  bell: "M6.75 11L8.5 6.5L12 4.5L10 11z",
  calendar: "M6.75 6.75H17.25L18.75 8.25V9.75H5.25V8.25z",
  library: "M4.5 5.25H6L6.75 6V18L6 18.75H4.5L3.75 18V6z",
  table: "M6.75 5.25H17.25L18.75 6.75V9.75H5.25V6.75z",
  pie: "M11.25 3.75H14.25L18.75 8.25V11.25H11.25z",
  network: "M12 15.5L14.5 18L12 20.5L9.5 18z",
  flag: "M6.75 5.25H17.25L14.25 9L17.25 12.75H6.75z",
  save: "M8.25 3.75H14.25V6.75L12.75 8.25H9.75L8.25 6.75z",
  shieldCheck: "M12 3L5.25 6V12L7 17.25L12 21z",
  file: "M14.25 3.75L17.25 6.75H14.25z",
  terminal: "M5.25 5.25H18.75L20.25 6.75V7H3.75V6.75z",
  fileTable: "M14.25 3.75L17.25 6.75H14.25z",
  plugin: "M3.75 13.5V18.75L5.25 20.25H10.5z",
  robot: "M6.75 9.75H15.75L17.25 11.25V12.75H5.25V11.25z",
  palette: "M3.75 15.75V8.25L8.25 3.75H12z",
  user: "M12 4.25L8.25 6.12V9.88L12 11.75z",
  mail: "M5.25 5.25H18.75L20.25 6.75V7.5L12 13L3.75 7.5V6.75z",
  cloud: "M5.25 17.25H18.75L20.25 15.75V14.25H3.75V15.75z",
  folderOpen: "M3.75 18.75L6 11.25H20.25L18 18.75z",
  key: "M9 9.5L10.75 11.25L9 13L7.25 11.25z",
  server: "M5.25 5.25H18.75L20.25 6.75V9.75L18.75 11.25H5.25L3.75 9.75V6.75z",
  schedule: "M5.25 5.25H17.25L18.75 6.75V9.75H3.75V6.75z",
  webhook: "M17.25 15.25L19.5 17.5L17.25 19.75L15 17.5z",
  channel: "M8.25 15.75H12L8.25 19.5z",
  report: "M14.25 3.75L17.25 6.75H14.25z",
  mapPin: "M12 7L14 9L12 11L10 9z",
  layers: "M12 4l8 4-8 4-8-4z",
  outlier: "M18 4.5L20.5 7L18 9.5L15.5 7z",
  tab: "M5.25 9.75V6.75L6.75 5.25H9.75L11.25 6.75V9.75z",
};

/**
 * Simpler drawings for 12 px (`size="small"`), drawn with a wider stroke (--icon-stroke-small):
 * arrows, chevrons, plus, minus and close. No other icon is drawn below 16 px (SmallIconName).
 */
const SMALL = {
  chevron: "M9.5 6 15.5 12l-6 6",
  back: "M14.5 6 8.5 12l6 6",
  chevronDown: "M6 9.5l6 6 6-6",
  chevronUp: "M6 14.5l6-6 6 6",
  close: "M6.5 6.5l11 11M17.5 6.5l-11 11",
  // Shafts on pixel centres at 12 px (11 units: 5.5 px), arms of equal length around them.
  plus: "M11 5v12M5 11h12",
  minus: "M5 11h12",
  arrowUp: "M11 17V5M5.5 10.5 11 5l5.5 5.5",
  arrowDown: "M11 5v12M5.5 11.5 11 17l5.5-5.5",
  arrowRight: "M5 11h12M11.5 5.5 17 11l-5.5 5.5",
  arrowLeft: "M17 11H5M10.5 5.5 5 11l5.5 5.5",
} as const satisfies Partial<Record<IconName, string>>;

/** The icons with a drawing of their own for 12 px: the only ones `size="small"` takes. */
export type SmallIconName = keyof typeof SMALL;

/** Whether an icon has its own 12 px drawing. */
export function hasSmallDrawing(name: IconName): name is SmallIconName {
  return Object.hasOwn(SMALL, name);
}

/** The filled parts of an icon (for the tests). */
export function iconFills(name: IconName): readonly string[] {
  return FILLS[name] ?? [];
}

/** The lit facet of an icon, if it has one (for the tests). */
export function iconFacet(name: IconName): string | undefined {
  return FACETS[name];
}

/**
 * Icons drawn on pixel centres instead of the grid's centre: a stroke on their middle would
 * straddle two pixels at 12,12. Each is centred on, and turns about, the point given here for
 * its 16 px drawing and its 12 px one (components.css, `data-origin="pixel"`); half a pixel off
 * the grid's centre at most.
 */
const PIXEL = { normal: 11.25, small: 11 } as const;

const PIXEL_ORIGINS: Partial<Record<IconName, { normal: number; small: number }>> = {
  plus: PIXEL,
  minus: PIXEL,
  arrowUp: PIXEL,
  arrowDown: PIXEL,
  arrowLeft: PIXEL,
  arrowRight: PIXEL,
  // A mark on the middle: the bar of an error, a warning or help, the stem of a note.
  alert: PIXEL,
  info: PIXEL,
  warning: PIXEL,
  help: PIXEL,
  // Hands, shafts, stems and antennas from the middle.
  clock: PIXEL,
  history: PIXEL,
  pie: PIXEL,
  sun: PIXEL,
  globe: PIXEL,
  plusSquare: PIXEL,
  pin: PIXEL,
  signOut: PIXEL,
  download: PIXEL,
  upload: PIXEL,
  screen: PIXEL,
  robot: PIXEL,
  key: PIXEL,
  fileTable: PIXEL,
  report: PIXEL,
  // Three evenly spaced lines: the middle one lies on the middle.
  log: PIXEL,
  text: PIXEL,
  settings: PIXEL,
};

/** The point an icon's drawing is centred on and turns about (for the tests). */
export function iconOrigin(name: IconName, small = false): number {
  const origin = PIXEL_ORIGINS[name];
  return origin === undefined ? 12 : small ? origin.small : origin.normal;
}

/** The 12 px drawing of an icon, if it has one (for the tests). */
export function iconSmallPath(name: IconName): string | undefined {
  return hasSmallDrawing(name) ? SMALL[name] : undefined;
}

/**
 * The motions of the icon language (board Icons.dc.html, frame 9; keyframes in components.css):
 * a facet lifts, a needle turns, a bell rings, knobs slide, light glints over glass, a head nods,
 * nodes tilt like crystals, a layer drops into place, a control turns a quarter, refresh turns,
 * a check draws itself, a star fills.
 */
export type IconMotion =
  | "lift"
  | "turn"
  | "ring"
  | "slide"
  | "glint"
  | "nod"
  | "tilt"
  | "drop"
  | "quarter"
  | "spin"
  | "draw"
  | "fill";

/** A piece of a moving part that is the icon's lit facet. */
export const FACET = "facet";

interface MotionSpec {
  motion: IconMotion;
  /**
   * The parts that move, each a list of pieces: whole subpaths of the outline, the facet (FACET)
   * or filled parts. Several parts move one after the other. Without parts the whole drawing
   * moves; only one part of an icon moves otherwise (the rest stays).
   */
  parts?: readonly (readonly string[])[];
}

const MOTIONS: Partial<Record<IconName, MotionSpec>> = {
  dashboards: { motion: "lift", parts: [[FACET, "M12.75 3.75H18L20.25 6V9.75H12.75z"]] },
  explore: { motion: "turn", parts: [[FACET, "M15.75 8.25L13.2 13.2L8.25 15.75L10.8 10.8z"]] },
  bell: { motion: "ring" },
  settings: { motion: "slide", parts: (FILLS.settings ?? []).map((knob) => [knob]) },
  search: { motion: "glint", parts: [[FACET]] },
  user: {
    motion: "nod",
    parts: [[FACET, "M12 4.25L15.75 6.12V9.88L12 11.75L8.25 9.88V6.12z"]],
  },
  network: {
    motion: "tilt",
    parts: [
      ["M6 4.5L8.5 7L6 9.5L3.5 7z"],
      ["M18 3.5L20.5 6L18 8.5L15.5 6z"],
      [FACET, "M12 15.5L14.5 18L12 20.5L9.5 18z"],
    ],
  },
  dataSources: { motion: "drop", parts: [[FACET, "M5.25 6.5L12 3.5L18.75 6.5L12 9.5z"]] },
  // The other entries of the navigation, from the same vocabulary: the door lifts, the folded
  // corner of a report lifts, the check on the shield lifts, the front person nods, the spark
  // of "Fragen" tilts.
  home: {
    motion: "lift",
    parts: [[FACET, "M9.75 20.25V15.75L11.25 14.25H12.75L14.25 15.75V20.25"]],
  },
  file: { motion: "lift", parts: [[FACET, "M14.25 3.75V6.75H17.25"]] },
  shieldCheck: { motion: "lift", parts: [["M9 12L11.25 14.25L15.5 10"]] },
  members: {
    motion: "nod",
    parts: [[FACET, "M9 4L12.75 5.75V9.25L9 11L5.25 9.25V5.75z"]],
  },
  ask: {
    motion: "tilt",
    parts: [["M12 7.5L12.9 9.6L15 10.5L12.9 11.4L12 13.5L11.1 11.4L9 10.5L11.1 9.6z"]],
  },
  plus: { motion: "quarter" },
  close: { motion: "quarter" },
  refresh: { motion: "spin" },
  check: { motion: "draw" },
  starFilled: { motion: "fill" },
};

/** How an icon moves, if it does (for the tests). */
export function iconMotion(name: IconName): MotionSpec | undefined {
  return MOTIONS[name];
}

/** The subpaths of an outline, each starting at an absolute move. */
export function subpaths(d: string): string[] {
  return d.split(/(?=M)/);
}

/**
 * One style for every icon: the 24 px grid, the stroke of `--icon-stroke` (components.css; the
 * attribute holds the same value for drawings without the stylesheet), round caps, mitered joins
 * that turn into bevels at sharp angles, the current text color, and the drawing inside 3 to 21
 * and centered on 12,12 (Icon.test.tsx). 16 px (the default), 20 px (sized by a class) and 24 px
 * (`size="xl"`, the glyph in a data source kind's tile) use the same drawing; `size="small"` (12 px)
 * is only for the icons with a simpler drawing of their own (SmallIconName): the others are never
 * drawn below 16 px.
 *
 * The drawing sits in one group (`icon__body`, which a press scales) and its moving parts in
 * groups of their own (`icon__part`); `data-motion` names the motion. The stylesheet decides
 * when it plays; `play` asks for it once, on a change of state the person caused (a check after
 * a test, a star after a click). Icons render with it only after such a change, never on load,
 * and drop it when the motion has ended, so a later render or hover never replays it by itself;
 * it plays again when `play` turns off and on, or the icon mounts anew.
 */
export function Icon({
  name,
  className,
  size,
  play = false,
}: {
  className?: string;
  play?: boolean;
} & ({ name: IconName; size?: "xl" | undefined } | { name: SmallIconName; size: "small" })) {
  const small = size === "small";
  const sized = small ? "icon--small" : size === "xl" ? "icon--xl" : null;
  const classes = ["icon", sized, className ?? null].filter(Boolean).join(" ");
  const smallPath = small ? iconSmallPath(name) : undefined;
  const outline = smallPath ?? PATHS[name];
  const fills = FILLS[name] ?? [];
  const facet = FACETS[name];
  const declared = MOTIONS[name];
  // A simpler 12 px drawing has no pieces to move one by one.
  const spec = smallPath !== undefined && declared?.parts !== undefined ? undefined : declared;
  const parts = spec?.parts;
  const moving = new Set(parts?.flat() ?? []);
  const rest =
    parts === undefined
      ? outline
      : subpaths(outline)
          .filter((d) => !moving.has(d))
          .join("");
  // The check draws itself along its length.
  const length = spec?.motion === "draw" ? 1 : undefined;

  // `play` holds until every moving part has finished once.
  const [ended, setEnded] = useState(false);
  const [wasPlay, setWasPlay] = useState(play);
  if (play !== wasPlay) {
    setWasPlay(play);
    if (play) {
      setEnded(false);
    }
  }
  const playing = play && !ended && spec !== undefined;
  const partCount = parts?.length ?? 1;
  // A native listener on the drawing: `animationend` bubbles up from each moving part, and it is
  // the standard event name everywhere (React would pick a prefixed name where the environment
  // lacks `AnimationEvent`).
  const svgRef = useRef<SVGSVGElement>(null);
  useEffect(() => {
    const svg = svgRef.current;
    if (!playing || svg === null) {
      return;
    }
    let endedParts = 0;
    function onAnimationEnd() {
      endedParts += 1;
      if (endedParts >= partCount) {
        setEnded(true);
      }
    }
    svg.addEventListener("animationend", onAnimationEnd);
    return () => svg.removeEventListener("animationend", onAnimationEnd);
  }, [playing, partCount]);

  const facetPath =
    facet === undefined ? null : (
      // The attribute holds the tint for drawings without the stylesheet; the token wins.
      <path key={FACET} className="icon__facet" d={facet} fill="currentColor" fillOpacity="0.2" />
    );

  function piece(d: string) {
    if (d === FACET) {
      return facetPath;
    }
    return fills.includes(d) ? (
      <path key={d} d={d} fill="currentColor" />
    ) : (
      <path key={d} d={d} pathLength={length} />
    );
  }

  const still = (
    <>
      {moving.has(FACET) ? null : facetPath}
      {rest === "" ? null : <path d={rest} pathLength={length} />}
      {fills
        .filter((d) => !moving.has(d))
        .map((d) => (
          <path key={d} d={d} fill="currentColor" />
        ))}
    </>
  );

  let body = still;
  if (spec !== undefined && parts === undefined) {
    body = <g className="icon__part">{still}</g>;
  } else if (parts !== undefined) {
    body = (
      <>
        {still}
        {parts.map((part) => (
          <g key={part.join(" ")} className="icon__part">
            {part.map(piece)}
          </g>
        ))}
      </>
    );
  }

  return (
    <svg
      className={classes}
      viewBox="0 0 24 24"
      fill={FILLED.has(name) ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={small ? "2" : "1.5"}
      strokeLinecap="round"
      strokeLinejoin="miter"
      strokeMiterlimit="2"
      aria-hidden="true"
      focusable="false"
      data-motion={spec?.motion}
      data-origin={PIXEL_ORIGINS[name] === undefined ? undefined : "pixel"}
      data-play={playing ? "" : undefined}
      ref={svgRef}
    >
      <g className="icon__body">{body}</g>
    </svg>
  );
}
