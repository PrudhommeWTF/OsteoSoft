// Publication de l'image Docker (release.yml) : la version est-elle deja publiee, et sous quelles
// etiquettes la publier ? Lecture seule : ce script ne publie rien.
//
//   node image-registry.mjs published 0.4.1-rc.43   -> « true » ou « false »
//   node image-registry.mjs tags 0.4.1-rc.43        -> une etiquette par ligne, dans l'ordre d'envoi
//
// Toute reponse douteuse (reseau, droits, registre en panne) est une erreur : la prendre pour
// « l'image n'existe pas » ferait ecraser une version deja publiee.

import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { semverCmp } from '../../server/lib/releases.mjs';

const IMAGE = 'prudhommewtf/osteosoft';
const REPOSITORY = 'https://github.com/PrudhommeWTF/OsteoSoft.git';
const MANIFEST_TYPES = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.docker.distribution.manifest.v2+json'
].join(', ');

/**
 * « latest » suit la plus haute version stable du depot : ni une preversion, ni la relance d'une
 * ancienne version n'y touche. Le numero exact vient en DERNIER : sa presence dans le registre veut
 * dire « publication terminee ». Si l'envoi s'arrete avant, une relance refait tout.
 * @param {string} version
 * @param {string[]} gitTags tags du depot (« v0.4.0 »…)
 */
export function imageTags(version, gitTags) {
  if (!gitTags.includes(`v${version}`)) throw new Error(`Le tag v${version} est absent du depot : liste des tags incomplete ?`);
  const isStable = (/** @type {string} */ v) => /^v?\d+\.\d+\.\d+$/.test(v);
  const isNewest = gitTags.filter(isStable).every((tag) => semverCmp(tag, version) <= 0);
  return isStable(version) && isNewest ? ['latest', version] : [version];
}

/**
 * @param {string} version
 * @param {{ user: string, token: string, fetch?: typeof globalThis.fetch }} options
 */
export async function isPublished(version, { user, token, fetch = globalThis.fetch }) {
  const auth = await fetch(`https://ghcr.io/token?service=ghcr.io&scope=repository:${IMAGE}:pull`, {
    headers: { Authorization: `Basic ${Buffer.from(`${user}:${token}`).toString('base64')}` }
  });
  if (!auth.ok) throw new Error(`Registre : connexion refusee (${auth.status}) ${await auth.text()}`);
  const { token: bearer } = /** @type {any} */ (await auth.json());

  const response = await fetch(`https://ghcr.io/v2/${IMAGE}/manifests/${version}`, {
    headers: { Authorization: `Bearer ${bearer}`, Accept: MANIFEST_TYPES }
  });
  if (response.status === 200) return true;
  const body = await response.text();
  // MANIFEST_UNKNOWN : etiquette absente ; NAME_UNKNOWN : paquet pas encore cree (premiere publication).
  if (response.status === 404 && /MANIFEST_UNKNOWN|NAME_UNKNOWN/.test(body)) return false;
  throw new Error(`Registre : reponse inattendue (${response.status}) ${body}`);
}

function gitTags() {
  const out = execFileSync('git', ['ls-remote', '--tags', '--refs', REPOSITORY], { encoding: 'utf8' });
  return out.split('\n').filter(Boolean).map((line) => line.split('refs/tags/')[1]);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [command, version] = process.argv.slice(2);
  if (!version) throw new Error('Usage : image-registry.mjs published|tags VERSION');
  if (command === 'published') {
    console.log(await isPublished(version, { user: process.env.GHCR_USER ?? '', token: process.env.GHCR_TOKEN ?? '' }));
  } else if (command === 'tags') {
    console.log(imageTags(version, gitTags()).join('\n'));
  } else {
    throw new Error(`Commande inconnue : ${command}`);
  }
}
