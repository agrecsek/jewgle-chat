export type Role = 'member' | 'admin'
export type Membership = Role | 'invite' | 'disabled'
export type Availability = 'online' | 'away' | 'offline' | 'dnd'
export type Profile = { id: string; display_name: string; avatar_url: string | null; avatar_path: string | null; avatar_revision: string | null; status: string; availability: Availability }
export type Room = { id: string; kind: 'space' | 'direct' | 'group'; title: string | null; created_by: string | null; archived_at: string | null; deleted_at: string | null; direct_closed_at?: string | null }
export type Space = { id: string; name: string; icon: string; description: string; join_by_default: boolean }
export type SpaceRole = 'owner' | 'manager' | 'member'
export const spaceRoleLabel = { owner: 'Owner', manager: 'Manager', member: 'Member' }
export type Member = { conversation_id: string; user_id: string; removed_at: string | null; left_at?: string | null; muted: boolean; pinned: boolean; space_role: Exclude<SpaceRole, 'owner'> }
export type Summary = { conversation_id: string; unread: number; read_at: string | null; last_message: string | null }
export type Message = { id: string; conversation_id: string; sender_id: string; body: string; parent_id: string | null; quoted_message_id?: string | null; mention_ids: string[]; created_at: string; edited_at: string | null; deleted_at: string | null; pending?: boolean; failed?: boolean }
export type Quote = { id: string; sender_id: string; excerpt: string; has_attachment: boolean }
export type Reaction = { message_id: string; emoji: string; user_id: string; active: boolean }
export type AttachmentCategory = 'image' | 'video' | 'audio' | 'document' | 'file'
export type Attachment = { id: string; object_path: string; filename: string; category: AttachmentCategory; media_type: string; bytes: number; created_at: string; caption: string; pixelated: boolean; message_id: string | null; uploader_id: string; removed_at: string | null }
export type AppSettings = { registrations_open: boolean; image_bytes: number; file_bytes: number; video_bytes: number; attachments_per_message: number; storage_budget: number; allowed_extensions: string[] }
export type Invite = { id: string; created_at: string; expires_at: string; max_uses: number; uses: number; revoked_at: string | null }
export type AdminMember = Profile & { role: Role; disabled_at: string | null; last_seen: string | null; created_at: string }
export const emoji = ['👍', '❤️', '😂', '🎉', '😮', '😢', '🔥', '👀', '🙌', '✨']
export const availabilityLabels: Record<Availability, string> = { online: 'Online', away: 'Away', offline: 'Offline', dnd: 'Do not disturb' }
export const bytesLabel = (bytes: number) => bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + ' MB' : bytes >= 1024 ? Math.round(bytes / 1024) + ' KB' : bytes + ' B'
export const clock = (stamp: string) => new Date(stamp).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
export const dayLabel = (stamp: string) => new Date(stamp).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })
