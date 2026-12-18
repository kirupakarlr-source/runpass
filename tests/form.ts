/** The registration form's other answers, for tests that sign runners up through the API. */
export const formFields = (phone: string) => ({
  answers: { 'q-bloodgroup': 'O+' },
  dob: '1995-06-15',
  gender: 'Female',
  emergencyName: 'Emergency Contact',
  emergencyPhone: `${phone.startsWith('6') ? '7' : '6'}${phone.slice(1)}`, // always different from their own number
});
