import React from 'react'
import { LuArrowUp, LuCheck, LuX } from 'react-icons/lu'
import Avatar from '../Avatar'
import KeyboardAwareView from '../KeyboardAwareView'
import './CommentThread.css'

/**
 * The seamless comment bar, plus the viewer's photo and the reply / edit
 * chip. Lift, keyboard inset, and the field itself stay on the page's
 * existing composer hooks — this only draws them.
 */
function CommentComposer({
  liftActive,
  inputRef,
  value,
  onChange,
  onSubmit,
  onFocus,
  onBlur,
  onKeyDown,
  placeholder,
  disabled,
  posting,
  editing,
  replyName,
  onCancelReply,
  onCancelEdit,
  error,
  viewer,
  maxLength = 2000,
}) {
  const hasText = !!value.trim()
  const sendDisabled = disabled || posting || !hasText

  // The field is disabled while the comment is sent, and iOS drops the keyboard
  // for that without telling the page. Leaving the field first tells it, so the
  // bar sets off with the keyboard.
  const handleSubmit = (e) => {
    if (!sendDisabled) inputRef?.current?.blur()
    onSubmit?.(e)
  }

  return (
    <KeyboardAwareView
      as="form"
      mode="composer"
      lift={liftActive}
      className="kb-composer-bar kb-composer-bar--seamless composer-bar cm-cmp"
      onSubmit={handleSubmit}
    >
      {editing && (
        <div className="composer__chip text-caption cm-cmp__chip">
          <span className="composer__chip-text">Editing comment</span>
          <button
            type="button"
            className="composer__chip-close"
            onClick={onCancelEdit}
            aria-label="Cancel editing"
          >
            <LuX size={16} aria-hidden="true" />
          </button>
        </div>
      )}
      {replyName && !editing && (
        <div className="composer__chip text-caption cm-cmp__chip">
          <span className="composer__chip-text">
            Replying to <strong>{replyName}</strong>
          </span>
          <button
            type="button"
            className="composer__chip-close"
            onClick={onCancelReply}
            aria-label="Cancel reply"
          >
            <LuX size={16} aria-hidden="true" />
          </button>
        </div>
      )}
      {error && (
        <p className="composer__error form-field__error" role="alert">{error}</p>
      )}
      <div className="cm-cmp__row">
        <Avatar
          avatarUrl={viewer?.avatarUrl || ''}
          name={viewer?.name || ''}
          seed={viewer?.userId || viewer?.name || ''}
          userId={viewer?.userId || null}
          size="sm"
          className="cm-cmp__me"
        />
        <div className="composer__shell">
          <textarea
            ref={inputRef}
            className="composer__input"
            value={value}
            onChange={onChange}
            placeholder={placeholder}
            rows={1}
            maxLength={maxLength}
            disabled={disabled || posting}
            aria-label={editing ? 'Edit comment text' : 'Comment text'}
            onFocus={onFocus}
            onBlur={onBlur}
            onKeyDown={onKeyDown}
          />
          <button
            type="submit"
            className={`composer__send${posting ? ' composer__send--busy' : ''}`}
            disabled={sendDisabled}
            aria-label={editing ? 'Save edit' : 'Send comment'}
          >
            {editing
              ? <LuCheck size={16} aria-hidden="true" />
              : <LuArrowUp size={16} aria-hidden="true" />}
          </button>
        </div>
      </div>
    </KeyboardAwareView>
  )
}

export default CommentComposer
