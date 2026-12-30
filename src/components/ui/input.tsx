import * as React from 'react'
import { Input as BaseInput } from '@base-ui/react/input'
import { CircleX, Eye, EyeOff } from 'lucide-react'
import { cn } from '@/lib/utils'

export type ControlSize = 'small' | 'middle' | 'large'
export type InputVariant = 'outlined' | 'filled' | 'borderless'
export type InputStatus = 'error' | 'warning'

const SIZE_STYLES: Record<ControlSize, string> = {
  small: 'h-[32px] rounded-[8px] px-2.5 text-[13px] leading-[18px]',
  middle: 'h-[36px] rounded-[8px] px-3 text-[13.5px] leading-[20px]',
  large: 'h-[40px] rounded-[9px] px-3.5 text-[14px] leading-[22px]',
}

const TEXTAREA_SIZE_STYLES: Record<ControlSize, string> = {
  small: 'rounded-[6px] px-2.5 py-1 text-[12.5px] leading-[1.55]',
  middle: 'rounded-[8px] px-3 py-1.5 text-[13.5px] leading-[1.55]',
  large: 'rounded-[9px] px-3.5 py-2 text-[14px] leading-[1.55]',
}

const ADDON_SIZE_STYLES: Record<ControlSize, string> = {
  small: 'h-[32px] px-2.5 text-[13px]',
  middle: 'h-[36px] px-3 text-[13.5px]',
  large: 'h-[40px] px-3.5 text-[14px]',
}

const ADDON_RADIUS_LEFT: Record<ControlSize, string> = {
  small: 'rounded-l-[4px]',
  middle: 'rounded-l-[6px]',
  large: 'rounded-l-[8px]',
}

const ADDON_RADIUS_RIGHT: Record<ControlSize, string> = {
  small: 'rounded-r-[4px]',
  middle: 'rounded-r-[6px]',
  large: 'rounded-r-[8px]',
}

function getFieldStateClasses(variant: InputVariant, status?: InputStatus, focusWithin = false) {
  const focusPrefix = focusWithin ? 'focus-within:' : 'focus:'

  if (variant === 'borderless') {
    return 'border border-transparent bg-transparent shadow-none'
  }

  if (variant === 'filled') {
    if (status === 'error') {
      return cn(
        'border border-transparent bg-[#fef2f2] hover:bg-[#fde8e8]',
        `${focusPrefix}border-[#dc4c4c] ${focusPrefix}bg-white ${focusPrefix}shadow-[0_0_0_2px_rgba(220,76,76,0.12)]`
      )
    }
    if (status === 'warning') {
      return cn(
        'border border-transparent bg-[#fdf6e2] hover:bg-[#fbf0cf]',
        `${focusPrefix}border-[#e7b84b] ${focusPrefix}bg-white ${focusPrefix}shadow-[0_0_0_2px_rgba(231,184,75,0.16)]`
      )
    }
    return cn(
      'border border-transparent bg-[#eef7f3] hover:bg-[#e4f2ec]',
      `${focusPrefix}border-[#0e9f8a] ${focusPrefix}bg-white ${focusPrefix}shadow-[0_0_0_2px_rgba(14,159,138,0.12)]`
    )
  }

  // outlined (default)
  if (status === 'error') {
    return cn(
      'border border-[#dc4c4c] bg-white hover:border-[#e66868]',
      `${focusPrefix}border-[#dc4c4c] ${focusPrefix}shadow-[0_0_0_2px_rgba(220,76,76,0.12)]`
    )
  }
  if (status === 'warning') {
    return cn(
      'border border-[#e7b84b] bg-white hover:border-[#ecc667]',
      `${focusPrefix}border-[#e7b84b] ${focusPrefix}shadow-[0_0_0_2px_rgba(231,184,75,0.16)]`
    )
  }
  return cn(
    'border border-[#d7e6df] bg-white hover:border-[#26b8a0]',
    `${focusPrefix}border-[#0e9f8a] ${focusPrefix}hover:border-[#0e9f8a] ${focusPrefix}bg-white ${focusPrefix}shadow-[0_0_0_2px_rgba(14,159,138,0.12)]`
  )
}

export interface InputProps
  extends Omit<React.ComponentPropsWithoutRef<typeof BaseInput>, 'size' | 'prefix' | 'onChange'> {
  onChange?: React.ChangeEventHandler<HTMLInputElement>
  size?: ControlSize
  htmlSize?: number
  variant?: InputVariant
  status?: InputStatus
  prefix?: React.ReactNode
  suffix?: React.ReactNode
  addonBefore?: React.ReactNode
  addonAfter?: React.ReactNode
  allowClear?: boolean
  onClear?: () => void
  showCount?: boolean
  wrapperClassName?: string
}

const Input = React.forwardRef<HTMLInputElement, InputProps>(
  (
    {
      className,
      wrapperClassName,
      size = 'middle',
      htmlSize,
      variant = 'outlined',
      status,
      prefix,
      suffix,
      addonBefore,
      addonAfter,
      allowClear = false,
      onClear,
      showCount = false,
      disabled,
      value,
      defaultValue,
      maxLength,
      onChange,
      ...props
    },
    forwardedRef
  ) => {
    const innerRef = React.useRef<HTMLInputElement | null>(null)
    const setRefs = React.useCallback(
      (node: HTMLInputElement | null) => {
        innerRef.current = node
        if (typeof forwardedRef === 'function') forwardedRef(node)
        else if (forwardedRef) forwardedRef.current = node
      },
      [forwardedRef]
    )

    const isControlled = value !== undefined
    const [uncontrolledValue, setUncontrolledValue] = React.useState(
      defaultValue != null ? String(defaultValue) : ''
    )
    const currentValue = isControlled ? String(value ?? '') : uncontrolledValue

    const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
      if (!isControlled) setUncontrolledValue(e.target.value)
      onChange?.(e)
    }

    const handleClear = (e: React.MouseEvent<HTMLButtonElement>) => {
      e.preventDefault()
      if (disabled) return
      if (!isControlled) {
        setUncontrolledValue('')
        if (innerRef.current) innerRef.current.value = ''
      }
      if (onChange) {
        const syntheticEvent = {
          target: { value: '', name: props.name, id: props.id },
          currentTarget: { value: '', name: props.name, id: props.id },
        } as unknown as React.ChangeEvent<HTMLInputElement>
        onChange(syntheticEvent)
      }
      onClear?.()
      innerRef.current?.focus()
    }

    const hasAffix = Boolean(prefix || suffix || allowClear || showCount)
    const hasAddon = Boolean(addonBefore || addonAfter)

    const countNode = showCount ? (
      <span className="shrink-0 text-xs text-[#8aa3ad] tabular-nums">
        {currentValue.length}
        {maxLength !== undefined ? ` / ${maxLength}` : ''}
      </span>
    ) : null

    const clearNode =
      allowClear && currentValue.length > 0 && !disabled ? (
        <button
          type="button"
          tabIndex={-1}
          onClick={handleClear}
          aria-label="清空输入"
          className="inline-flex shrink-0 cursor-pointer items-center justify-center text-[#9cb3bc] transition-colors hover:text-[#46616e]"
        >
          <CircleX className="h-3.5 w-3.5" />
        </button>
      ) : null

    const coreInput = hasAffix ? (
      <span
        className={cn(
          'inline-flex w-full items-center gap-1.5 text-[#173342] outline-none transition-[border-color,background-color,box-shadow] duration-200',
          SIZE_STYLES[size],
          getFieldStateClasses(variant, status, true),
          disabled && 'cursor-not-allowed border-[#ddebe4] bg-[#f2f8f5] text-[#8aa3ad] hover:border-[#ddebe4]',
          addonBefore && 'rounded-l-none',
          addonAfter && 'rounded-r-none',
          className
        )}
      >
        {prefix && (
          <span className="inline-flex shrink-0 items-center text-[#7a929e] [&_svg]:h-3.5 [&_svg]:w-3.5">
            {prefix}
          </span>
        )}
        <BaseInput
          ref={setRefs}
          size={htmlSize}
          disabled={disabled}
          value={isControlled ? value : uncontrolledValue}
          maxLength={maxLength}
          onChange={handleChange}
          className="h-full min-w-0 flex-1 border-0 bg-transparent p-0 text-inherit placeholder:text-[#8aa3ad] outline-none disabled:cursor-not-allowed"
          {...props}
        />
        {clearNode}
        {countNode}
        {suffix && (
          <span className="inline-flex shrink-0 items-center text-[#7a929e] [&_svg]:h-3.5 [&_svg]:w-3.5">
            {suffix}
          </span>
        )}
      </span>
    ) : (
      <BaseInput
        ref={setRefs}
        size={htmlSize}
        disabled={disabled}
        value={isControlled ? value : undefined}
        defaultValue={!isControlled ? defaultValue : undefined}
        maxLength={maxLength}
        onChange={handleChange}
        className={cn(
          'flex w-full text-[#173342] placeholder:text-[#8aa3ad] outline-none transition-[border-color,background-color,box-shadow] duration-200',
          SIZE_STYLES[size],
          getFieldStateClasses(variant, status, false),
          disabled && 'cursor-not-allowed border-[#ddebe4] bg-[#f2f8f5] text-[#8aa3ad] hover:border-[#ddebe4]',
          addonBefore && 'rounded-l-none',
          addonAfter && 'rounded-r-none',
          className
        )}
        {...props}
      />
    )

    if (!hasAddon) return coreInput

    return (
      <span className={cn('inline-flex w-full items-center', wrapperClassName)}>
        {addonBefore && (
          <span
            className={cn(
              'inline-flex shrink-0 items-center border border-r-0 border-[#d7e6df] bg-[#f4faf7] text-[#46616e]',
              ADDON_SIZE_STYLES[size],
              ADDON_RADIUS_LEFT[size]
            )}
          >
            {addonBefore}
          </span>
        )}
        <span className="min-w-0 flex-1">{coreInput}</span>
        {addonAfter && (
          <span
            className={cn(
              'inline-flex shrink-0 items-center border border-l-0 border-[#d7e6df] bg-[#f4faf7] text-[#46616e]',
              ADDON_SIZE_STYLES[size],
              ADDON_RADIUS_RIGHT[size]
            )}
          >
            {addonAfter}
          </span>
        )}
      </span>
    )
  }
)
Input.displayName = 'Input'

export interface InputPasswordProps extends Omit<InputProps, 'type'> {
  visibilityToggle?: boolean
}

const InputPassword = React.forwardRef<HTMLInputElement, InputPasswordProps>(
  ({ visibilityToggle = true, suffix, ...props }, ref) => {
    const [visible, setVisible] = React.useState(false)

    const toggleNode = visibilityToggle ? (
      <button
        type="button"
        tabIndex={-1}
        onClick={() => setVisible((v) => !v)}
        aria-label={visible ? '隐藏密码' : '显示密码'}
        className="inline-flex cursor-pointer items-center justify-center text-[#7a929e] transition-colors hover:text-[#173342]"
      >
        {visible ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
      </button>
    ) : null

    return (
      <Input
        ref={ref}
        type={visible ? 'text' : 'password'}
        suffix={
          suffix || toggleNode ? (
            <span className="inline-flex items-center gap-1.5">
              {suffix}
              {toggleNode}
            </span>
          ) : undefined
        }
        {...props}
      />
    )
  }
)
InputPassword.displayName = 'InputPassword'

export interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  size?: ControlSize
  variant?: InputVariant
  status?: InputStatus
  showCount?: boolean
}

const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  (
    {
      className,
      size = 'middle',
      variant = 'outlined',
      status,
      showCount = false,
      disabled,
      value,
      defaultValue,
      maxLength,
      onChange,
      ...props
    },
    ref
  ) => {
    const isControlled = value !== undefined
    const [uncontrolledValue, setUncontrolledValue] = React.useState(
      defaultValue != null ? String(defaultValue) : ''
    )
    const currentValue = isControlled ? String(value ?? '') : uncontrolledValue

    const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      if (!isControlled) setUncontrolledValue(e.target.value)
      onChange?.(e)
    }

    const field = (
      <textarea
        ref={ref}
        disabled={disabled}
        value={isControlled ? value : undefined}
        defaultValue={!isControlled ? defaultValue : undefined}
        maxLength={maxLength}
        onChange={handleChange}
        className={cn(
          'block w-full resize-y text-[#173342] placeholder:text-[#8aa3ad] outline-none transition-[border-color,background-color,box-shadow] duration-200',
          TEXTAREA_SIZE_STYLES[size],
          getFieldStateClasses(variant, status, false),
          disabled && 'cursor-not-allowed border-[#ddebe4] bg-[#f2f8f5] text-[#8aa3ad] hover:border-[#ddebe4]',
          className
        )}
        {...props}
      />
    )

    if (!showCount) return field

    return (
      <div className="relative w-full">
        {field}
        <div className="mt-1 text-right text-xs text-[#8aa3ad] tabular-nums">
          {currentValue.length}
          {maxLength !== undefined ? ` / ${maxLength}` : ''}
        </div>
      </div>
    )
  }
)
Textarea.displayName = 'Textarea'

export { Input, InputPassword, Textarea }
