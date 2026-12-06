import {
  Children,
  Fragment,
  isValidElement,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import type { CSSProperties, ReactNode } from 'react';
import {
  Button,
  Header,
  ListBox,
  ListBoxItem,
  ListBoxSection,
  Popover,
  Select as AriaSelect,
  SelectValue,
} from 'react-aria-components';
import { CaretDownIcon, CheckIcon } from '../icons';
import './ui.css';

interface SelectItem {
  key: string;
  value: string;
  label: string;
  disabled: boolean;
}

interface SelectGroup {
  label: string | null;
  items: SelectItem[];
}

export interface SelectChangeEvent {
  target: { value: string; name?: string };
  currentTarget: { value: string; name?: string };
}

export interface SelectProps {
  value?: string | number | null;
  onChange?: (event: SelectChangeEvent) => void;
  /** `<option>` and `<optgroup>` elements, as for a native select. */
  children: ReactNode;
  id?: string;
  name?: string;
  className?: string;
  style?: CSSProperties;
  disabled?: boolean;
  required?: boolean;
  title?: string;
  placeholder?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
}

// React Aria keys must be non-empty; native option values may be ''.
const keyFor = (value: string) => `v:${value}`;

function textOf(node: ReactNode): string {
  return Children.toArray(node)
    .map((child) =>
      typeof child === 'string' || typeof child === 'number'
        ? String(child)
        : isValidElement<{ children?: ReactNode }>(child)
          ? textOf(child.props.children)
          : '',
    )
    .join('');
}

type OptionProps = {
  value?: string | number;
  disabled?: boolean;
  label?: string;
  children?: ReactNode;
};

function collect(
  children: ReactNode,
  groups: SelectGroup[],
  into?: SelectGroup,
): void {
  Children.forEach(children, (child) => {
    if (!isValidElement<OptionProps>(child)) return;
    if (child.type === Fragment) {
      collect(child.props.children, groups, into);
    } else if (child.type === 'optgroup') {
      const group: SelectGroup = { label: child.props.label ?? '', items: [] };
      groups.push(group);
      collect(child.props.children, groups, group);
    } else if (child.type === 'option') {
      const label = textOf(child.props.children);
      const value = String(child.props.value ?? label);
      let target = into;
      if (!target) {
        const last = groups[groups.length - 1];
        if (last && last.label === null) target = last;
        else {
          target = { label: null, items: [] };
          groups.push(target);
        }
      }
      target.items.push({
        key: keyFor(value),
        value,
        label,
        disabled: Boolean(child.props.disabled),
      });
    }
  });
}

export function parseOptions(children: ReactNode): SelectGroup[] {
  const groups: SelectGroup[] = [];
  collect(children, groups);
  // Native selects tolerate repeated values (a placeholder plus a disabled
  // "nothing available" row); a React Aria collection does not.
  const seen = new Set<string>();
  for (const group of groups) {
    for (const item of group.items) {
      let key = item.key;
      for (let copy = 2; seen.has(key); copy++) key = `${item.key}#${copy}`;
      item.key = key;
      seen.add(key);
    }
  }
  return groups.filter((group) => group.items.length > 0);
}

export default function Select({
  value,
  onChange,
  children,
  id,
  name,
  className,
  style,
  disabled,
  required,
  title,
  placeholder = 'Select…',
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
}: SelectProps) {
  // Popovers must render inside an open <dialog>, or its top layer hides them.
  const [portalContainer, setPortalContainer] = useState<Element | undefined>();
  // React Aria names the trigger with aria-labelledby (the selected value),
  // which overrides a plain <label htmlFor> or a wrapping <label>. Bind such
  // a label explicitly so screen readers still announce the field name.
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [labelId, setLabelId] = useState<string | undefined>();
  const fallbackLabelId = useId();
  const hasOwnName = Boolean(ariaLabel || ariaLabelledBy || title);
  useEffect(() => {
    const trigger = triggerRef.current;
    if (hasOwnName || !trigger) return;
    const label =
      (id
        ? trigger.ownerDocument.querySelector<HTMLLabelElement>(
            `label[for="${CSS.escape(id)}"]`,
          )
        : null) ?? trigger.closest('label');
    if (!label) return;
    if (!label.id) label.id = fallbackLabelId;
    setLabelId(label.id);
  }, [hasOwnName, id, fallbackLabelId]);
  const groups = parseOptions(children);
  const items = groups.flatMap((group) => group.items);
  const current = value == null ? '' : String(value);
  // An empty value is "nothing chosen", like a native select's placeholder
  // option: selecting the '' item would satisfy `required` while the field
  // still holds ''. Show that option's label as the placeholder instead.
  const emptyItem = items.find((item) => item.value === '');
  const selected =
    current === '' ? undefined : items.find((item) => item.value === current);

  const renderItem = (item: SelectItem) => (
    <ListBoxItem
      key={item.key}
      id={item.key}
      textValue={item.label}
      isDisabled={item.disabled}
      className="ui-select-item"
    >
      {({ isSelected }) => (
        <>
          <span className="ui-select-item-label">{item.label}</span>
          {isSelected && <CheckIcon weight="bold" size={14} aria-hidden />}
        </>
      )}
    </ListBoxItem>
  );

  return (
    <AriaSelect
      className="ui-select"
      selectedKey={selected ? selected.key : null}
      onSelectionChange={(key) => {
        const next = items.find((item) => item.key === key);
        if (!next) return;
        const target = { value: next.value, name };
        onChange?.({ target, currentTarget: target });
      }}
      isDisabled={disabled}
      isRequired={required}
      name={name}
      placeholder={emptyItem?.label || placeholder}
      aria-label={ariaLabel ?? title}
      aria-labelledby={ariaLabelledBy ?? (hasOwnName ? undefined : labelId)}
    >
      <Button
        id={id}
        data-value={current}
        className={['ui-select-trigger', className].filter(Boolean).join(' ')}
        style={style}
        ref={(el: HTMLButtonElement | null) => {
          triggerRef.current = el;
          const dialog = el?.closest('dialog') ?? undefined;
          setPortalContainer((prev) => (prev === dialog ? prev : dialog));
        }}
      >
        <SelectValue className="ui-select-value" />
        <CaretDownIcon
          className="ui-select-caret"
          weight="bold"
          size={14}
          aria-hidden
        />
      </Button>
      <Popover
        className="ui-popover ui-select-popover"
        UNSTABLE_portalContainer={portalContainer}
        offset={4}
      >
        <ListBox className="ui-select-list">
          {groups.map((group, index) =>
            group.label === null ? (
              group.items.map(renderItem)
            ) : (
              <ListBoxSection
                key={`${group.label}-${index}`}
                className="ui-select-section"
              >
                <Header className="ui-select-section-label">
                  {group.label}
                </Header>
                {group.items.map(renderItem)}
              </ListBoxSection>
            ),
          )}
        </ListBox>
      </Popover>
    </AriaSelect>
  );
}
