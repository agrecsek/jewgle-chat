import { SmilePlus } from 'lucide-react'
import { emojiChoices } from './emoji'
import { PopupMenu } from './ui'

export function EmojiPicker({ reaction = false, disabled, pick }: {
  reaction?: boolean
  disabled?: boolean
  pick: (symbol: string) => void
}) {
  return <PopupMenu label={reaction ? 'Add reaction' : 'Insert emoji'} className="icon-button" disabled={disabled}
    panelLabel={reaction ? 'Emoji reactions' : 'Emoji picker'} panelClassName="emoji-grid" preferAbove={!reaction}
    trigger={<SmilePlus size={reaction ? 16 : 19} />}>
    {emojiChoices.map(([symbol, name]) => <button key={symbol} type="button" aria-label={name} title={name} onClick={() => pick(symbol)}>{symbol}</button>)}
  </PopupMenu>
}
