// Deux cabinets A et B, un responsable dans chacun (même profil, droits choisis par le test) et
// un compte qui a ce même profil mais n'est rattaché à aucun cabinet. Sert aux tests de
// cloisonnement : une personne du cabinet A ne doit ni voir ni modifier le cabinet B, et un
// compte sans cabinet ne doit rien voir.

import { buildAccessRightsForPermissions } from '../../lib/access.mjs';
import { createClient, setupCleanInstance, createOffice, createUser } from './harness.mjs';

export const PASSWORD_A = 'Cabinet-A!2026x';
export const PASSWORD_B = 'Cabinet-B!2026x';
export const PASSWORD_ORPHAN = 'Sans-cabinet!2026';

/**
 * @param {{ baseUrl: string }} server
 * @param {string[]} permissions droits du profil « Responsable de cabinet »
 */
export async function twoOffices(server, permissions) {
  const { client: admin, officeId: officeA, adminPassword } = await setupCleanInstance(server.baseUrl);
  const officeB = await createOffice(admin, 'Cabinet B');

  const created = await admin.post('/api/access-profiles', { label: 'Responsable de cabinet' });
  if (created.status !== 201) throw new Error(`profil non créé (${created.status})`);
  const profileId = created.body.profile.id;
  const rights = await admin.put(`/api/access-profiles/${profileId}/rights`, { rights: buildAccessRightsForPermissions(permissions) });
  if (rights.status !== 204) throw new Error(`droits du profil non enregistrés (${rights.status})`);

  const userA = await createUser(admin, { username: 'resp-a', password: PASSWORD_A, profileId, officeIds: [officeA] });
  const userB = await createUser(admin, { username: 'resp-b', password: PASSWORD_B, profileId, officeIds: [officeB] });
  const orphanId = await createUser(admin, { username: 'sans-cabinet', password: PASSWORD_ORPHAN, profileId, officeIds: [] });

  const login = async (username, password) => {
    const client = createClient(server.baseUrl);
    const r = await client.login(username, password);
    if (r.status !== 200) throw new Error(`connexion de ${username} impossible (${r.status}) : ${r.raw?.slice(0, 200)}`);
    return client;
  };

  return {
    admin,
    adminPassword,
    officeA,
    officeB,
    profileId,
    userA,
    userB,
    orphanId,
    a: await login('resp-a', PASSWORD_A),
    b: await login('resp-b', PASSWORD_B),
    orphan: await login('sans-cabinet', PASSWORD_ORPHAN)
  };
}
