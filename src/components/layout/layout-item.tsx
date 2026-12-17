import type {
  DraggableAttributes,
  DraggableSyntheticListeners,
} from '@dnd-kit/core'
import {
  alpha,
  ListItem,
  ListItemButton,
  ListItemIcon,
  ListItemText,
} from '@mui/material'
import type { CSSProperties, ReactNode } from 'react'
import { useMatch, useNavigate, useResolvedPath } from 'react-router'

import { useVerge } from '@/hooks/use-verge'

interface SortableProps {
  setNodeRef?: (element: HTMLElement | null) => void
  attributes?: DraggableAttributes
  listeners?: DraggableSyntheticListeners
  style?: CSSProperties
  isDragging?: boolean
  disabled?: boolean
}

interface Props {
  to: string
  children: string
  icon: ReactNode[]
  sortable?: SortableProps
  onActivate?: () => string | void
}
export const LayoutItem = (props: Props) => {
  const { to, children, icon, sortable, onActivate } = props
  const { verge } = useVerge()
  const { menu_icon } = verge ?? {}
  const navCollapsed = verge?.collapse_navbar ?? false
  const resolved = useResolvedPath(to)
  const match = useMatch({ path: resolved.pathname, end: true })
  const navigate = useNavigate()

  const effectiveMenuIcon =
    navCollapsed && menu_icon === 'disable' ? 'monochrome' : menu_icon

  const { setNodeRef, attributes, listeners, style, isDragging, disabled } =
    sortable ?? {}

  const draggable = Boolean(sortable) && !disabled
  const dragHandleProps = draggable
    ? { ...(attributes ?? {}), ...(listeners ?? {}) }
    : undefined

  return (
    <ListItem
      ref={setNodeRef}
      style={style}
      sx={[{ p: '2px 10px' }, isDragging ? { opacity: 0.78 } : {}]}
    >
      <ListItemButton
        selected={!!match}
        {...(dragHandleProps ?? {})}
        aria-current={match ? 'page' : undefined}
        sx={({ palette }) => ({
          borderRadius: '11px',
          minHeight: 42,
          py: 0.6,
          px: 1.75,
          cursor: draggable ? 'grab' : 'pointer',
          color: match ? palette.primary.main : palette.text.secondary,
          '& .MuiListItemText-primary': {
            fontSize: 14,
            fontWeight: match ? 700 : 500,
            lineHeight: 1.4,
          },
          '&.Mui-selected, &.Mui-selected:hover': {
            bgcolor: alpha(
              palette.primary.main,
              palette.mode === 'light' ? 0.1 : 0.18,
            ),
          },
          '&:hover': {
            color: palette.primary.main,
            bgcolor: alpha(palette.primary.main, 0.055),
          },
        })}
        title={navCollapsed ? children : undefined}
        aria-label={navCollapsed ? children : undefined}
        onClick={() => {
          const nextPath = onActivate?.()
          navigate(nextPath ?? to)
        }}
      >
        {effectiveMenuIcon !== 'disable' && (
          <ListItemIcon
            sx={{ color: 'inherit', minWidth: 34, '& svg': { fontSize: 20 } }}
          >
            {effectiveMenuIcon === 'colorful' ? (icon[1] ?? icon[0]) : icon[0]}
          </ListItemIcon>
        )}
        <ListItemText primary={children} />
      </ListItemButton>
    </ListItem>
  )
}
