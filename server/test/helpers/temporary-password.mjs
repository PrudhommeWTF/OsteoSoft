/**
 * Remplace le mot de passe temporaire donné par une restauration (le client doit être connecté).
 * Le mot de passe temporaire est redemandé, comme pour tout changement de mot de passe.
 * @param {any} client @param {string} temporaryPassword @param {string} newPassword
 */
export async function changeTemporaryPassword(client, temporaryPassword, newPassword) {
  const profile = (await client.get('/api/profile/me')).body.profile;
  const saved = await client.put('/api/profile/me', { ...profile, password: newPassword, currentPassword: temporaryPassword });
  if (saved.status !== 204) throw new Error(`changement du mot de passe : ${saved.status} ${saved.raw?.slice(0, 200)}`);
}
