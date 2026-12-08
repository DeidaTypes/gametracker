import React, { forwardRef } from 'react'
import './AchUi.css'

/**
 * The achievements button kit. Every tappable control on an achievements screen
 * is one of these seven components (list rows keep their own classes). Sizes,
 * states and wording are locked in the Dec 8 mockup
 * (docs/design/checkpoint_achievements_deeper.html); all CSS is in AchUi.css.
 *
 * Every component renders a <button type="button"> and forwards the rest of its
 * props (onClick, disabled, aria-*, className, ...). `disabled` also sets
 * aria-disabled. Icons are line icons passed as elements, never emoji.
 */

function cx(...parts) {
  return parts.filter(Boolean).join(' ')
}

/** Shared button props: type, disabled + aria-disabled. */
function buttonProps({ disabled, ...rest }) {
  return { type: 'button', disabled, 'aria-disabled': disabled ? true : undefined, ...rest }
}

/**
 * Primary (48, accent fill, one per popup at most) or secondary (44, surface
 * with a hairline border). Optional 16px icon before or after the label.
 */
export const AchButton = forwardRef(function AchButton(
  { variant = 'secondary', icon, iconAfter, fullWidth = false, className, children, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      {...buttonProps(rest)}
      className={cx(
        'ach-ui-btn',
        `ach-ui-btn--${variant === 'primary' ? 'primary' : 'secondary'}`,
        fullWidth && 'ach-ui-btn--full',
        className,
      )}
    >
      {icon ? (
        <span className="ach-ui-btn__icon" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      {children}
      {iconAfter ? (
        <span className="ach-ui-btn__icon" aria-hidden="true">
          {iconAfter}
        </span>
      ) : null}
    </button>
  )
})

/** A 34 high pill drawn inside a 44 tap area. */
export const AchChip = forwardRef(function AchChip(
  { selected = false, icon, className, children, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      {...buttonProps(rest)}
      aria-pressed={selected}
      className={cx('ach-ui-chip', selected && 'ach-ui-chip--selected', className)}
    >
      <span className="ach-ui-chip__face">
        {icon ? (
          <span className="ach-ui-chip__icon" aria-hidden="true">
            {icon}
          </span>
        ) : null}
        {children}
      </span>
    </button>
  )
})

/**
 * Options share one track; the selected option sits on --bg-surface-2.
 * options: [{ id, label, count }]
 */
export function AchSegment({ options, value, onChange, ariaLabel, className }) {
  return (
    <div role="tablist" aria-label={ariaLabel} className={cx('ach-ui-seg', className)}>
      {options.map((option) => {
        const selected = option.id === value
        return (
          <button
            key={option.id}
            type="button"
            role="tab"
            aria-selected={selected}
            className={cx('ach-ui-seg__option', selected && 'ach-ui-seg__option--selected')}
            onClick={() => onChange?.(option.id)}
          >
            {option.label}
            {option.count !== undefined && option.count !== null ? (
              <span className="ach-ui-seg__count">{option.count}</span>
            ) : null}
          </button>
        )
      })}
    </div>
  )
}

/** Accent text with a 44 tap area: section "Edit" and sort labels. */
export const AchTextAction = forwardRef(function AchTextAction(
  { className, children, ...rest },
  ref,
) {
  return (
    <button ref={ref} {...buttonProps(rest)} className={cx('ach-ui-text', className)}>
      {children}
    </button>
  )
})

/** 44 x 44, 22px line icon. `label` is the accessible name (required). */
export const AchIconButton = forwardRef(function AchIconButton(
  { label, icon, className, children, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      {...buttonProps(rest)}
      aria-label={label}
      className={cx('ach-ui-icon-btn', className)}
    >
      <span className="ach-ui-icon-btn__icon" aria-hidden="true">
        {icon || children}
      </span>
    </button>
  )
})

/** 62 high action tile: 18px icon over a 12px label. */
export const AchTile = forwardRef(function AchTile(
  { icon, label, active, className, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      {...buttonProps(rest)}
      aria-pressed={active === undefined ? undefined : Boolean(active)}
      className={cx('ach-ui-tile', active && 'ach-ui-tile--active', className)}
    >
      {icon ? (
        <span className="ach-ui-tile__icon" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      <span className="ach-ui-tile__label">{label}</span>
    </button>
  )
})
