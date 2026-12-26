import { expect, type Page } from '@playwright/test';

/** The registration form's other answers, for tests that sign runners up through the API. */
export const formFields = (phone: string) => ({
  answers: { 'q-bloodgroup': 'O+' },
  dob: '1995-06-15',
  gender: 'Female',
  emergencyName: 'Emergency Contact',
  emergencyPhone: `${phone.startsWith('6') ? '7' : '6'}${phone.slice(1)}`, // always different from their own number
});

/** Date of birth: day, month and year ("1995-06-15"). */
export async function fillDob(page: Page, iso: string) {
  const [y, m, d] = iso.split('-');
  await page.getByTestId('dob-day').fill(String(Number(d)));
  await page.getByTestId('dob-month').selectOption(String(Number(m)));
  await page.getByTestId('dob-year').fill(y);
}

/** "Next" on the registration form, and the step it leads to. */
export async function nextStep(page: Page, to: 'contact' | 'kit' | 'check') {
  await page.getByTestId('register-next').click();
  await expect(page.locator(`form[data-step="${to}"]`)).toBeVisible();
}

/** Fills the public form step by step, up to "Check your details" (or sends it). `gender: null` = not asked. */
export async function fillForm(page: Page, p: { name: string; phone: string; dob: string; gender: string | null; tshirtSize: string; blood?: string }, send = true) {
  await page.getByLabel('Full name').fill(p.name);
  await fillDob(page, p.dob);
  if (p.gender) await page.getByRole('radio', { name: p.gender, exact: true }).click();
  await nextStep(page, 'contact');
  await page.getByLabel('Phone number').fill(p.phone);
  await nextStep(page, 'kit');
  await page.getByRole('radio', { name: p.tshirtSize, exact: true }).click();
  await page.getByRole('radio', { name: p.blood ?? 'O+', exact: true }).click();
  await nextStep(page, 'check');
  if (send) await page.getByTestId('register-submit').click();
}
