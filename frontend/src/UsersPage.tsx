import { useEffect, useState, type FormEvent } from 'react';

interface User {
  id: string;
  name: string;
  email: string;
}

type UserList =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; users: User[] };

const addError = 'Could not add the user. Try again.';

function isUser(value: unknown): value is User {
  return typeof value === 'object' && value !== null
    && 'id' in value && typeof value.id === 'string'
    && 'name' in value && typeof value.name === 'string'
    && 'email' in value && typeof value.email === 'string';
}

export function UsersPage() {
  const [list, setList] = useState<UserList>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [confirmation, setConfirmation] = useState('');

  useEffect(() => {
    const controller = new AbortController();

    async function loadUsers() {
      try {
        const response = await fetch('/users', { signal: controller.signal });
        if (!response.ok) throw new Error('Could not load users');
        const users: unknown = await response.json();
        if (!Array.isArray(users) || !users.every(isUser)) throw new Error('Invalid user list');
        if (!controller.signal.aborted) setList({ status: 'ready', users });
      } catch {
        if (!controller.signal.aborted) setList({ status: 'error' });
      }
    }

    void loadUsers();
    return () => controller.abort();
  }, [attempt]);

  async function addUser(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting || list.status !== 'ready') return;
    setSubmitError('');
    setConfirmation('');

    if (!name.trim()) {
      setSubmitError('Enter a name.');
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch('/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), email: email.trim() }),
      });

      if (!response.ok) {
        const body = await response.json().catch(() => null);
        setSubmitError(typeof body?.error === 'string' ? body.error : addError);
        return;
      }

      const user: unknown = await response.json();
      if (!isUser(user)) throw new Error('Invalid user');
      setList((current) => {
        if (current.status !== 'ready') return current;
        return { status: 'ready', users: [...current.users, user] };
      });
      setName('');
      setEmail('');
      setConfirmation(`${user.name} was added.`);
    } catch {
      setSubmitError(addError);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main>
      <h1>Users</h1>
      <div className="users-layout">
        <section className="card" aria-labelledby="user-list-title">
          <h2 id="user-list-title">User directory</h2>
          {list.status === 'loading' && <p role="status">Loading users…</p>}
          {list.status === 'error' && (
            <>
              <p role="alert">Could not load users.</p>
              <button type="button" onClick={() => {
                setList({ status: 'loading' });
                setAttempt((current) => current + 1);
              }}>Retry</button>
            </>
          )}
          {list.status === 'ready' && (
            <>
              <table aria-labelledby="user-list-title" className="users-table">
                <thead>
                  <tr><th scope="col">Name</th><th scope="col">Email</th></tr>
                </thead>
                <tbody>
                  {list.users.map((user) => (
                    <tr key={user.id}><td>{user.name}</td><td>{user.email}</td></tr>
                  ))}
                </tbody>
              </table>
              {list.users.length === 0 && <p>No users yet.</p>}
            </>
          )}
        </section>
        <section className="card" aria-labelledby="add-user-title">
          <h2 id="add-user-title">Add a user</h2>
          <form className="user-form" onSubmit={addUser}>
            <div>
              <label htmlFor="user-name">Name</label>
              <input id="user-name" name="name" autoComplete="name" maxLength={100} required
                value={name} onChange={(event) => setName(event.target.value)} readOnly={submitting} />
            </div>
            <div>
              <label htmlFor="user-email">Email</label>
              <input id="user-email" name="email" type="email" autoComplete="email" maxLength={254} required
                value={email} onChange={(event) => setEmail(event.target.value)} readOnly={submitting} />
            </div>
            <button type="submit" disabled={submitting || list.status !== 'ready'}>
              {submitting ? 'Adding user…' : 'Add user'}
            </button>
            {submitError && <p role="alert">{submitError}</p>}
            {confirmation && <p role="status">{confirmation}</p>}
          </form>
        </section>
      </div>
    </main>
  );
}
