import { Flag, SlidersHorizontal, Trophy, Users } from 'lucide-react'

const ICONS = {
  clear_out: Flag,
  game_club: Users,
  achievement_hunt: Trophy,
  house_rules: SlidersHorizontal,
}

function KindMark({ kind, size = 18 }) {
  const Icon = ICONS[kind] || Flag
  return <Icon size={size} aria-hidden="true" />
}

export default KindMark
