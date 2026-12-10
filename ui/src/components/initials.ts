/** Up to two initials for the avatar: of the first and the last word, as on the blueprint. */
export function initialsOf(name: string): string {
  // Words that start with a letter, so "(de)" or "&" never gives an initial.
  const letters = name
    .trim()
    .split(/\s+/u)
    .map((word) => /^\p{L}/u.exec(word)?.[0])
    .filter((letter): letter is string => letter !== undefined)
    // One code point per initial: "ß" upper-cases to "SS", which would read as two.
    .map((letter) => Array.from(letter.toLocaleUpperCase())[0] ?? letter);
  const first = letters[0];
  const last = letters.length > 1 ? letters.at(-1) : undefined;
  return first === undefined ? "?" : `${first}${last ?? ""}`;
}
