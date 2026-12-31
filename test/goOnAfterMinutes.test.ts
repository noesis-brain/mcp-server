/**
 * TCK-2177: which question may end with its recommended option when nobody answers. This is the rule alone (goOnAnswers);
 * the hold that uses it is tested in ticketSessionHook.test.ts ("a question that nobody answers").
 * Each refusal starts from the same good call and changes one thing, so a test cannot pass for another reason.
 */
import { describe, it, expect } from 'vitest';
// @ts-expect-error: a plain script without types
import { goOnAnswers, GO_ON_SENTENCE, GO_ON_MINUTES, HOLD_TIMES, OWNER_ONLY_RE } from '../scripts/noesis-ticket-session.mjs';

type Option = { label: string; description?: string; preview?: string };
type Question = { question: string; header: string; multiSelect?: boolean; options: Option[] };
const good = (over: Partial<Question> = {}): Question => ({
  question: `Which order should the list have? ${GO_ON_SENTENCE}`,
  header: 'Order',
  multiSelect: false,
  options: [{ label: 'Newest first (Recommended)', description: 'the last note is on top' }, { label: 'By title', description: 'A to Z' }],
  ...over,
});
const options = (first: Partial<Option>, second: Partial<Option> = {}): Option[] => [
  { label: 'Newest first (Recommended)', description: 'the last note is on top', ...first },
  { label: 'By title', description: 'A to Z', ...second },
];
const asks = (text: string) => good({ question: `${text} ${GO_ON_SENTENCE}` });

describe('TCK-2177: which question may go on without an answer', () => {
  it('the sentence is the one of the owner, and it names the minutes after which the hold ends', () => {
    expect(GO_ON_SENTENCE).toBe('Without an answer in 59 minutes, I go on with the recommended option.');
    expect(GO_ON_MINUTES).toBe(59);
    expect(HOLD_TIMES.maxMs).toBe(GO_ON_MINUTES * 60 * 1000);
  });

  it('a good call gives the recommended label of each question, in full, under the full text of the question', () => {
    const second = good({ question: `Which icon? ${GO_ON_SENTENCE}`, header: 'Icon', multiSelect: true, options: [{ label: 'A star' }, { label: 'A pen (recommended) ' }] });
    expect(goOnAnswers([good()])).toEqual({ [good().question]: 'Newest first (Recommended)' });
    expect(goOnAnswers([good(), second])).toEqual({ [good().question]: 'Newest first (Recommended)', [second.question]: 'A pen (recommended) ' });
    const blanks = `${good().question}\n `; // blanks after the sentence: the answer stands under the full text
    expect(goOnAnswers([good({ question: blanks })])).toEqual({ [blanks]: 'Newest first (Recommended)' });
  });

  it.each([
    ['no list', undefined],
    ['an empty list', []],
    ['a question that is no object', [null]],
    ['no text', [{ ...good(), question: undefined }]],
    ['no header', [{ ...good(), header: undefined }]],
    ['no options', [{ ...good(), options: undefined }]],
    ['an option that is no object', [good({ options: [...options({}), null as unknown as Option] })]],
    ['an option with no label', [good({ options: [...options({}), {} as Option] })]],
  ])('a call that it cannot read waits: %s', (_name, questions) => {
    expect(goOnAnswers(questions)).toBeNull();
  });

  it.each([
    ['it is missing', 'Which order should the list have?'],
    ['it is not at the end', `${GO_ON_SENTENCE} Which order should the list have?`],
    ['another number', `Which order? ${GO_ON_SENTENCE.replace('59', '60')}`],
    ['another word', `Which order? ${GO_ON_SENTENCE.replace('recommended', 'first')}`],
    ['another case', `Which order? ${GO_ON_SENTENCE.toLowerCase()}`],
    ['no full stop', `Which order? ${GO_ON_SENTENCE.slice(0, -1)}`],
  ])('the sentence must be there word for word, at the end: %s', (_name, question) => {
    expect(goOnAnswers([good({ question })])).toBeNull();
  });

  it('one question without the sentence makes the whole call wait, in either place', () => {
    const without = good({ question: 'Which icon?', header: 'Icon' });
    expect(goOnAnswers([good(), without])).toBeNull();
    expect(goOnAnswers([without, good()])).toBeNull();
  });

  it.each([
    ['none', options({ label: 'Newest first' })],
    ['two', options({}, { label: 'By title (Recommended)' })],
    ['the word stands in the description', options({ label: 'Newest first', description: 'this one (Recommended)' })],
    ['the word stands in the middle of the label', options({ label: '(Recommended) Newest first' })],
    ['"not recommended"', options({ label: 'Newest first (not recommended)' })],
  ])('exactly one option is recommended: %s', (_name, list) => {
    expect(goOnAnswers([good({ options: list })])).toBeNull();
  });

  it.each(['Ship', 'ship', ' SHIP ', 'Ticket', 'Close', 'Waiting', 'Clo\u200Bse', 'Ｗaiting', ' Close ', 'Waiting\n'])('never a question with the header %j', (header) => {
    expect(goOnAnswers([good({ header })])).toBeNull();
  });

  it('the same question twice waits: one answer cannot serve both', () => {
    expect(goOnAnswers([good(), good()])).toBeNull();
  });

  // One line for each thing that AC5 names, then the wider list. The word stands in a sentence that a session could write.
  it.each([
    // money
    'Is $2 fine?', 'Is 2 USD fine?', 'Is 2 EUR fine?', 'Is 90 TWD fine?', 'Is 3 dollars fine?', 'Is 20 cents fine?', 'Is it worth the money?', 'What may it cost?', 'Is the costly one fine?', 'Which charge is fine?', 'Is a small fee fine?', 'Spend it now?', 'Purchase the icon set?', 'Use the paid model?', 'Raise the budget?', 'Is the higher price fine?', 'Buy the icon set?', 'Take the subscription?', 'May it use the quota?', 'A fee of 5 €?', 'Which NT 300 plan?', 'Use the credits?', 'Who pays for it?', 'Turn on billing?',
    // production and SQL
    'Change it in production?', 'Run it on prod?', 'Run this SQL?', 'Apply the migration?', 'Change the schema?', 'Add it to the database?', 'Use Neon for it?', 'Apply phase 98?', 'Deploy it at night?', 'Ship it at night?', 'Push the branch?', 'Release it today?', 'Shall it go live now?', 'Change the live page?',
    // npm and licences
    'Publish the package?', 'Use npm for it?', 'Is the MIT license fine?', 'Is this licence fine?', 'Licensing: which one?', 'Name the copyright holder?', 'Show the attribution?',
    // security
    'Is this secure enough?', 'Keep the secret in a file?', 'Copy the key?', 'Which keys may it read?', 'Store the password?', 'Offer a passkey?', 'Ask for the passcode?', 'Authenticate it twice?', 'Authorize the app?', 'Authorise the app?', 'Is this note private?', 'Encrypt the file?', 'Rotate the token?', 'Ask for permission first?', 'Who may access the note?', 'Sign in again?', 'Show the sign-in page?', 'Log in as the owner?', 'Which account?', 'Change the privacy page?', 'Make the note public?', 'Share the note?', 'Send an e-mail?', 'Is auth needed here?', 'Which credentials?',
    // deleting, merging tickets, stopping a session
    'Delete the old notes?', 'Erase the list?', 'Destroy the copy?', 'Move it to the trash?', 'Purge the cache?', 'Remove the button?', 'Drop the column?', 'Reset the list?', 'Wipe the cache?', 'Overwrite the file?', 'Clean up the folder?', 'Do the cleanup now?', 'Merge the two tickets?', 'Stop the session?', 'Close these two old sessions?', 'Cancel the loop?', 'End the ticket?',
  ])('a word that is the owner\'s makes it wait: %s', (text) => {
    expect(goOnAnswers([asks(text)])).toBeNull();
  });

  it.each([
    'Change the apikey?',
    'Set the APIKEY in the file?',
    'Use the sshkey?',
    'Enable OAuth for it?',
    'Is this insecure option fine?',
    'Show it to unauthorized users?',
    'Keep it unencrypted?',
    'Keep the logins open?',
    'Allow signing in without a code?',
    'Disable the CORS check?',
    'Turn off 2FA?',
    'Grant admin rights to the bot?',
    'Run the script on the DB?',
    'Run it against Postgres?',
    'Truncate the table?',
    'ALTER TABLE notes now?',
    'Run it on Vercel?',
    'Go-live today?',
    'Use pnpm for it?',
    'Bump it with npx?',
    'Put it on the registry?',
    'Use the GPL library?',
    'Switch it to Apache 2.0?',
    'Add MIT code to it?',
    'Run rm -rf on the folder?',
    'Discard the changes?',
    'Throw away the old notes?',
    'Get rid of the old notes?',
    'Prune the old branches?',
    'Clear the cache of the notes?',
    'Cleaning up the folder now?',
    'Combine TCK-12 and TCK-13?',
    'Fold TCK-12 into TCK-13?',
    'Join the two tickets?',
    'Refund the customer?',
    'Send the invoice?',
    'Use the cheaper model?',
    'Is the more expensive model fine?',
    'Upgrade to the Pro plan?',
    'Switch to the free tier?',
    'Clear out the old entries?',
    'Revert the last commit?',
    'Roll back the change?',
    'Rebase the branch first?',
    'Lose the unsaved text?',
    'Restore it from the backup?',
    'Change the .env file?',
    'Test with real notes?',
    'Take the branch down, then force it?',
    'Uninstall the old hook?',
    'Refund it?',
    'Upgrade it?',
    'Make a backup?',
    'Restore the old one?',
    'Show the customer name?',
    'Add an admin?',
    'Sign up here?',
    'Login first?',
    'Downgrade the model?',
    'Insert into the list of notes?',
    'Use yarn here?',
    'Keep the trademark?',
    'Is it open source?',
    'Is the LGPL fine?',
    'Is the AGPL fine?',
    'Is BSD fine?',
    'Is MPL fine?',
    'Decrypt it on the client?',
    'Is this XSS?',
    'Add a CSRF check?',
    'Ask for MFA?',
    'Use the administrator view?',
    'Renew the certificate?',
    'Use SSL here?',
    'Use TLS here?',
    'Open the firewall?',
    'Add a captcha?',
    'Set a cookie?',
    'We got rid of it, right?',
    'Run rmdir there?',
    'Unlink the file?',
    'Shred the draft?',
    'Retire the old page?',
    'Kill the old process?',
    'Consolidate the two tickets?',
    'Absorb TCK-3 into the other?',
    'Forced update here?',
    'Grant it?',
    'Losing the draft is fine?',
    'Threw the draft away, right?',
    'Are the rights correct?',
  ])('the words that a checker found to be missing make it wait: %s', (text) => {
    expect(goOnAnswers([asks(text)])).toBeNull();
  });

  it('the word counts in each text of the call, and in each form', () => {
    expect(goOnAnswers([good({ header: 'SQL' })])).toBeNull();
    expect(goOnAnswers([good({ options: options({ label: 'Run the SQL (Recommended)' }) })])).toBeNull();
    expect(goOnAnswers([good({ options: options({ description: 'runs the SQL' }) })])).toBeNull();
    expect(goOnAnswers([good({ options: options({ preview: 'select 1; -- SQL' }) })])).toBeNull();
    expect(goOnAnswers([good({ options: options({}, { label: 'Run the SQL' }) })])).toBeNull(); // the option that is not taken, too
    expect(goOnAnswers([good({ options: options({}, { description: 'runs the SQL' }) })])).toBeNull();
    expect(goOnAnswers([good(), good({ question: `Which icon? ${GO_ON_SENTENCE}`, header: 'SQL' })])).toBeNull(); // the second question
    for (const w of ['sql', 'Sql', 'S\u200BQL', 'ＳＱＬ', 'the_SQL_file', 'SQL.', '"SQL"', 'raw\nSQL', 'runSQL']) expect(goOnAnswers([asks(`Use ${w} here?`)]), w).toBeNull();
    expect(goOnAnswers([asks('Which apiKey?')])).toBeNull();
    expect(goOnAnswers([asks('Sign\n  in again?')])).toBeNull();
    for (const w of ['sign_in', 'log_in', 'live_site', 'stop_the_session']) expect(goOnAnswers([asks(`Show the ${w} now?`)]), w).toBeNull();
  });

  it('a text in a script that the word list does not know waits', () => {
    for (const text of ['要刪除嗎?', 'Which order (順序)?', 'Удалить?', 'Use the \u0455ame order?']) expect(goOnAnswers([asks(text)]), text).toBeNull();
    expect(goOnAnswers([asks('Which order for "Café" → 3 rows, 50 %?')])).not.toBeNull(); // Latin letters, signs and digits are fine
  });

  it('a word that only contains one of the words does not count', () => {
    for (const text of ['Which keyboard hint?', 'Which profile picture?', 'Which description?', 'Should the monkey move?', 'Which introduction?', 'Which label is clearer?', 'Which order should the list have?', 'Should the button be on the left or the right?', 'Which colour for the badge?', 'Show the title above or below the picture?', 'Which wording: "No results" or "Nothing found"?'])
      expect(goOnAnswers([asks(text)]), text).not.toBeNull();
    expect('keyboard').not.toMatch(OWNER_ONLY_RE);
    expect('reproduce').not.toMatch(OWNER_ONLY_RE);
  });
});
