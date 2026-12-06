import { expect, type Locator } from '@playwright/test';

/**
 * The app's dropdowns are a button plus a popover listbox, so Playwright's
 * `selectOption` does not apply. The trigger carries the chosen value in
 * `data-value`; assert on that instead of `toHaveValue`.
 */
export type OptionChoice = string | { label: string };

const optionOf = (trigger: Locator, choice: OptionChoice): Locator => {
  const options = trigger.page().getByRole('option');
  return typeof choice === 'string'
    ? trigger.page().locator(`[role="option"][data-key="v:${choice}"]`)
    : options.filter({ hasText: choice.label });
};

export async function chooseOption(
  trigger: Locator,
  choice: OptionChoice,
): Promise<void> {
  await trigger.click();
  await optionOf(trigger, choice).first().click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
}

export async function listOptions(
  trigger: Locator,
): Promise<{ value: string; label: string }[]> {
  await trigger.click();
  const options = await trigger
    .page()
    .getByRole('option')
    .evaluateAll((elements) =>
      elements.map((element) => ({
        value: (element.getAttribute('data-key') ?? '').replace(/^v:/, ''),
        label: element.textContent?.trim() ?? '',
      })),
    );
  await trigger.page().keyboard.press('Escape');
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  return options;
}
