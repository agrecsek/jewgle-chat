export const emojiChoices = [
  ['😀', 'Grinning face'], ['😃', 'Grinning face with big eyes'], ['😄', 'Grinning face with smiling eyes'],
  ['😁', 'Beaming face'], ['😂', 'Face with tears of joy'], ['🤣', 'Rolling on the floor laughing'],
  ['😊', 'Smiling face with smiling eyes'], ['🙂', 'Slightly smiling face'], ['🙃', 'Upside-down face'], ['😉', 'Winking face'],
  ['😍', 'Smiling face with heart eyes'], ['🥰', 'Smiling face with hearts'], ['😘', 'Face blowing a kiss'],
  ['😎', 'Smiling face with sunglasses'], ['🤩', 'Star-struck'], ['🥳', 'Partying face'],
  ['🤔', 'Thinking face'], ['🤨', 'Face with raised eyebrow'], ['😐', 'Neutral face'], ['🙄', 'Face with rolling eyes'],
  ['😏', 'Smirking face'], ['😬', 'Grimacing face'], ['😮', 'Face with open mouth'], ['😱', 'Face screaming in fear'],
  ['😢', 'Crying face'], ['😭', 'Loudly crying face'], ['😤', 'Face with steam from nose'], ['😡', 'Enraged face'],
  ['💀', 'Skull'], ['🤡', 'Clown face'], ['👍', 'Thumbs up'], ['👎', 'Thumbs down'], ['👏', 'Clapping hands'],
  ['🙌', 'Raising hands'], ['🙏', 'Folded hands'], ['✌️', 'Victory hand'], ['🤝', 'Handshake'], ['💪', 'Flexed biceps'],
  ['👀', 'Eyes'], ['❤️', 'Red heart'], ['💔', 'Broken heart'], ['🔥', 'Fire'], ['💯', 'Hundred points'],
  ['🎉', 'Party popper'], ['✨', 'Sparkles'], ['✅', 'Check mark button'], ['❌', 'Cross mark'],
  ['🚀', 'Rocket'], ['🎮', 'Video game'], ['🗿', 'Moai'],
] as const

export function insertEmoji(draft: string, from: number, to: number, symbol: string) {
  const text = draft.slice(0, from) + symbol + draft.slice(to)
  return text.length <= 8000 ? { text, cursor: from + symbol.length } : { text: draft, cursor: to }
}
