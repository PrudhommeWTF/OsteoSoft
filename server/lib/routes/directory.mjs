// Répertoire du cabinet et recherche de personnes.
//
// Extrait de server/index.mjs sans changement de comportement. L'ordre des routes est celui
// d'avant ; ce qui sert aussi à d'autres domaines reste dans index.mjs et arrive par `deps`.

import { z } from 'zod';
import { SUPER_ADMIN_PROFILE_ID } from '../access.mjs';

/** @param {import('express').Express} app @param {Record<string, any>} deps */
export function registerDirectoryRoutes(app, deps) {
  const {
    authMiddleware, colleaguesCondition, db, getScopedOfficeOptions, mapDirectoryContactRow, requirePermission,
    serializeCsvCell, writeAuditLog
  } = deps;

  app.get('/api/directory/contacts', authMiddleware, requirePermission('read-directory'), (req, res) => {
    const isAdmin = req.userAccess?.role === 'admin';
    const offices = getScopedOfficeOptions(req.userAccess, isAdmin);
    const allowedOfficeIds = new Set(offices.map((office) => Number(office.id)).filter((id) => Number.isInteger(id) && id > 0));

    const requestedOfficeId = Number(req.query.officeId);
    const officeIdFilter = Number.isInteger(requestedOfficeId) && requestedOfficeId > 0 ? requestedOfficeId : null;

    if (officeIdFilter != null && !allowedOfficeIds.has(officeIdFilter)) {
      return res.status(403).json({ message: 'Acces refuse a ce cabinet' });
    }

    if (!isAdmin && allowedOfficeIds.size === 0) {
      return res.json({ contacts: [], offices, selectedOfficeId: officeIdFilter });
    }

    const search = String(req.query.search ?? '').trim().toLowerCase();
    const kindFilter = String(req.query.kind ?? '').trim().toLowerCase();

    const whereParts = [];
    const params = [];

    if (!isAdmin) {
      const placeholders = [...allowedOfficeIds].map(() => '?').join(', ');
      whereParts.push(`dc.office_id IN (${placeholders})`);
      params.push(...allowedOfficeIds);
    }

    if (officeIdFilter != null) {
      whereParts.push('dc.office_id = ?');
      params.push(officeIdFilter);
    }

    if (kindFilter === 'person' || kindFilter === 'company') {
      whereParts.push('dc.kind = ?');
      params.push(kindFilter);
    }

    if (search) {
      const searchLike = `%${search}%`;
      whereParts.push(`(
      lower(trim(dc.last_name || ' ' || dc.first_name)) LIKE ?
      OR lower(dc.first_name) LIKE ?
      OR lower(dc.last_name) LIKE ?
      OR lower(dc.organization) LIKE ?
      OR lower(dc.role) LIKE ?
      OR lower(dc.email) LIKE ?
      OR lower(dc.mobile_phone) LIKE ?
      OR lower(dc.landline_phone) LIKE ?
      OR lower(dc.city) LIKE ?
      OR lower(dc.postal_code) LIKE ?
      OR lower(o.name) LIKE ?
    )`);
      params.push(
        searchLike,
        searchLike,
        searchLike,
        searchLike,
        searchLike,
        searchLike,
        searchLike,
        searchLike,
        searchLike,
        searchLike,
        searchLike
      );
    }

    const rows = db
      .prepare(
        `SELECT dc.id, dc.office_id, o.name AS office_name, dc.kind,
              dc.first_name, dc.last_name, dc.organization, dc.role,
              dc.email, dc.mobile_phone, dc.landline_phone,
              dc.address_line1, dc.address_line2, dc.postal_code, dc.city, dc.country,
              dc.notes, dc.created_at, dc.updated_at
       FROM directory_contacts dc
       INNER JOIN offices o ON o.id = dc.office_id
       ${whereParts.length ? `WHERE ${whereParts.join(' AND ')}` : ''}
       ORDER BY lower(dc.last_name) ASC, lower(dc.first_name) ASC, lower(dc.organization) ASC, dc.id ASC`
      )
      .all(...params)
      .map(mapDirectoryContactRow);

    return res.json({ contacts: rows, offices, selectedOfficeId: officeIdFilter });
  });

  app.get('/api/directory/contacts/count', authMiddleware, requirePermission('read-directory'), (req, res) => {
    const isAdmin = req.userAccess?.role === 'admin';
    const offices = getScopedOfficeOptions(req.userAccess, isAdmin);
    const allowedOfficeIds = offices
      .map((office) => Number(office.id))
      .filter((id) => Number.isInteger(id) && id > 0);

    if (!isAdmin && allowedOfficeIds.length === 0) {
      return res.json({ count: 0 });
    }

    if (isAdmin) {
      const totalCount = Number(
        db.prepare('SELECT COUNT(*) AS count FROM directory_contacts').get()?.count ?? 0
      );
      return res.json({ count: totalCount });
    }

    const placeholders = allowedOfficeIds.map(() => '?').join(', ');
    const scopedCount = Number(
      db
        .prepare(`SELECT COUNT(*) AS count FROM directory_contacts WHERE office_id IN (${placeholders})`)
        .get(...allowedOfficeIds)?.count ?? 0
    );

    return res.json({ count: scopedCount });
  });

  app.post('/api/directory/contacts', authMiddleware, requirePermission('create-directory-contact'), (req, res) => {
    const parsed = z
      .object({
        officeId: z.number().int().positive(),
        kind: z.enum(['person', 'company']).optional().default('person'),
        firstName: z.string().trim().max(120).optional().default(''),
        lastName: z.string().trim().max(120).optional().default(''),
        organization: z.string().trim().max(200).optional().default(''),
        role: z.string().trim().max(120).optional().default(''),
        email: z.string().trim().max(160).optional().default(''),
        mobilePhone: z.string().trim().max(50).optional().default(''),
        landlinePhone: z.string().trim().max(50).optional().default(''),
        address1: z.string().trim().max(200).optional().default(''),
        address2: z.string().trim().max(200).optional().default(''),
        postalCode: z.string().trim().max(20).optional().default(''),
        city: z.string().trim().max(120).optional().default(''),
        country: z.string().trim().max(80).optional().default('France'),
        notes: z.string().trim().max(4000).optional().default(''),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      return res.status(400).json({ message: 'Payload invalide' });
    }

    const isAdmin = req.userAccess?.role === 'admin';
    const offices = getScopedOfficeOptions(req.userAccess, isAdmin);
    const allowedOfficeIds = new Set(offices.map((office) => Number(office.id)).filter((id) => Number.isInteger(id) && id > 0));

    if (!allowedOfficeIds.has(parsed.data.officeId)) {
      return res.status(403).json({ message: 'Acces refuse a ce cabinet' });
    }

    const officeExists = db.prepare('SELECT id FROM offices WHERE id = ?').get(parsed.data.officeId);
    if (!officeExists) {
      return res.status(404).json({ message: 'Cabinet introuvable' });
    }

    if (!parsed.data.firstName && !parsed.data.lastName && !parsed.data.organization) {
      return res.status(400).json({ message: 'Renseignez au moins un nom ou une organisation' });
    }

    const result = db
      .prepare(
        `INSERT INTO directory_contacts (
         office_id, kind, first_name, last_name, organization, role,
         email, mobile_phone, landline_phone,
         address_line1, address_line2, postal_code, city, country,
         notes, created_by, updated_by
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        parsed.data.officeId,
        parsed.data.kind,
        parsed.data.firstName,
        parsed.data.lastName,
        parsed.data.organization,
        parsed.data.role,
        parsed.data.email,
        parsed.data.mobilePhone,
        parsed.data.landlinePhone,
        parsed.data.address1,
        parsed.data.address2,
        parsed.data.postalCode,
        parsed.data.city,
        parsed.data.country,
        parsed.data.notes,
        req.user.sub,
        req.user.sub
      );

    const row = db
      .prepare(
        `SELECT dc.id, dc.office_id, o.name AS office_name, dc.kind,
              dc.first_name, dc.last_name, dc.organization, dc.role,
              dc.email, dc.mobile_phone, dc.landline_phone,
              dc.address_line1, dc.address_line2, dc.postal_code, dc.city, dc.country,
              dc.notes, dc.created_at, dc.updated_at
       FROM directory_contacts dc
       INNER JOIN offices o ON o.id = dc.office_id
       WHERE dc.id = ?`
      )
      .get(Number(result.lastInsertRowid));

    writeAuditLog(req.user.sub, 'CREATE', 'directory_contacts', String(result.lastInsertRowid), {
      officeId: parsed.data.officeId,
      kind: parsed.data.kind
    });

    return res.status(201).json({ contact: mapDirectoryContactRow(row) });
  });

  app.put('/api/directory/contacts/:id', authMiddleware, requirePermission('edit-directory-contact'), (req, res) => {
    const contactId = Number(req.params.id);
    if (!Number.isInteger(contactId) || contactId <= 0) {
      return res.status(400).json({ message: 'ID invalide' });
    }

    const parsed = z
      .object({
        officeId: z.number().int().positive(),
        kind: z.enum(['person', 'company']).optional().default('person'),
        firstName: z.string().trim().max(120).optional().default(''),
        lastName: z.string().trim().max(120).optional().default(''),
        organization: z.string().trim().max(200).optional().default(''),
        role: z.string().trim().max(120).optional().default(''),
        email: z.string().trim().max(160).optional().default(''),
        mobilePhone: z.string().trim().max(50).optional().default(''),
        landlinePhone: z.string().trim().max(50).optional().default(''),
        address1: z.string().trim().max(200).optional().default(''),
        address2: z.string().trim().max(200).optional().default(''),
        postalCode: z.string().trim().max(20).optional().default(''),
        city: z.string().trim().max(120).optional().default(''),
        country: z.string().trim().max(80).optional().default('France'),
        notes: z.string().trim().max(4000).optional().default(''),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      return res.status(400).json({ message: 'Payload invalide' });
    }

    const existing = db.prepare('SELECT id, office_id FROM directory_contacts WHERE id = ?').get(contactId);
    if (!existing) {
      return res.status(404).json({ message: 'Contact introuvable' });
    }

    const isAdmin = req.userAccess?.role === 'admin';
    const offices = getScopedOfficeOptions(req.userAccess, isAdmin);
    const allowedOfficeIds = new Set(offices.map((office) => Number(office.id)).filter((id) => Number.isInteger(id) && id > 0));

    if (!allowedOfficeIds.has(Number(existing.office_id)) || !allowedOfficeIds.has(parsed.data.officeId)) {
      return res.status(403).json({ message: 'Acces refuse a ce cabinet' });
    }

    if (!parsed.data.firstName && !parsed.data.lastName && !parsed.data.organization) {
      return res.status(400).json({ message: 'Renseignez au moins un nom ou une organisation' });
    }

    db.prepare(
      `UPDATE directory_contacts
     SET office_id = ?, kind = ?, first_name = ?, last_name = ?, organization = ?, role = ?,
         email = ?, mobile_phone = ?, landline_phone = ?,
         address_line1 = ?, address_line2 = ?, postal_code = ?, city = ?, country = ?,
         notes = ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP
     WHERE id = ?`
    ).run(
      parsed.data.officeId,
      parsed.data.kind,
      parsed.data.firstName,
      parsed.data.lastName,
      parsed.data.organization,
      parsed.data.role,
      parsed.data.email,
      parsed.data.mobilePhone,
      parsed.data.landlinePhone,
      parsed.data.address1,
      parsed.data.address2,
      parsed.data.postalCode,
      parsed.data.city,
      parsed.data.country,
      parsed.data.notes,
      req.user.sub,
      contactId
    );

    const row = db
      .prepare(
        `SELECT dc.id, dc.office_id, o.name AS office_name, dc.kind,
              dc.first_name, dc.last_name, dc.organization, dc.role,
              dc.email, dc.mobile_phone, dc.landline_phone,
              dc.address_line1, dc.address_line2, dc.postal_code, dc.city, dc.country,
              dc.notes, dc.created_at, dc.updated_at
       FROM directory_contacts dc
       INNER JOIN offices o ON o.id = dc.office_id
       WHERE dc.id = ?`
      )
      .get(contactId);

    writeAuditLog(req.user.sub, 'UPDATE', 'directory_contacts', String(contactId), {
      officeId: parsed.data.officeId,
      kind: parsed.data.kind
    });

    return res.json({ contact: mapDirectoryContactRow(row) });
  });

  app.delete('/api/directory/contacts/:id', authMiddleware, requirePermission('delete-directory-contact'), (req, res) => {
    const contactId = Number(req.params.id);
    if (!Number.isInteger(contactId) || contactId <= 0) {
      return res.status(400).json({ message: 'ID invalide' });
    }

    const existing = db.prepare('SELECT id, office_id FROM directory_contacts WHERE id = ?').get(contactId);
    if (!existing) {
      return res.status(404).json({ message: 'Contact introuvable' });
    }

    const isAdmin = req.userAccess?.role === 'admin';
    const offices = getScopedOfficeOptions(req.userAccess, isAdmin);
    const allowedOfficeIds = new Set(offices.map((office) => Number(office.id)).filter((id) => Number.isInteger(id) && id > 0));
    if (!allowedOfficeIds.has(Number(existing.office_id))) {
      return res.status(403).json({ message: 'Acces refuse a ce cabinet' });
    }

    db.prepare('DELETE FROM directory_contacts WHERE id = ?').run(contactId);
    writeAuditLog(req.user.sub, 'DELETE', 'directory_contacts', String(contactId));
    return res.status(204).send();
  });

  app.get('/api/directory/contacts/export', authMiddleware, requirePermission('export-directory'), (req, res) => {
    const isAdmin = req.userAccess?.role === 'admin';
    const offices = getScopedOfficeOptions(req.userAccess, isAdmin);
    const allowedOfficeIds = new Set(offices.map((office) => Number(office.id)).filter((id) => Number.isInteger(id) && id > 0));

    if (!isAdmin && allowedOfficeIds.size === 0) {
      return res.status(403).json({ message: 'Aucun cabinet disponible pour export' });
    }

    const requestedOfficeId = Number(req.query.officeId);
    const officeIdFilter = Number.isInteger(requestedOfficeId) && requestedOfficeId > 0 ? requestedOfficeId : null;
    if (officeIdFilter != null && !allowedOfficeIds.has(officeIdFilter)) {
      return res.status(403).json({ message: 'Acces refuse a ce cabinet' });
    }

    const whereParts = [];
    const params = [];

    if (!isAdmin) {
      const placeholders = [...allowedOfficeIds].map(() => '?').join(', ');
      whereParts.push(`dc.office_id IN (${placeholders})`);
      params.push(...allowedOfficeIds);
    }

    if (officeIdFilter != null) {
      whereParts.push('dc.office_id = ?');
      params.push(officeIdFilter);
    }

    const rows = db
      .prepare(
        `SELECT dc.id, dc.office_id, o.name AS office_name, dc.kind,
              dc.first_name, dc.last_name, dc.organization, dc.role,
              dc.email, dc.mobile_phone, dc.landline_phone,
              dc.address_line1, dc.address_line2, dc.postal_code, dc.city, dc.country,
              dc.notes, dc.created_at, dc.updated_at
       FROM directory_contacts dc
       INNER JOIN offices o ON o.id = dc.office_id
       ${whereParts.length ? `WHERE ${whereParts.join(' AND ')}` : ''}
       ORDER BY lower(dc.last_name) ASC, lower(dc.first_name) ASC, lower(dc.organization) ASC, dc.id ASC`
      )
      .all(...params)
      .map(mapDirectoryContactRow);

    const header = [
      'id',
      'cabinet',
      'type',
      'nom',
      'prenom',
      'organisation',
      'fonction',
      'email',
      'mobile',
      'fixe',
      'adresse1',
      'adresse2',
      'code_postal',
      'ville',
      'pays'
    ];

    const lines = [header.join(';')];
    for (const row of rows) {
      lines.push([
        row.id,
        row.officeName,
        row.kind,
        row.lastName,
        row.firstName,
        row.organization,
        row.role,
        row.email,
        row.mobilePhone,
        row.landlinePhone,
        row.address1,
        row.address2,
        row.postalCode,
        row.city,
        row.country,
      ].map((value) => serializeCsvCell(value, ';')).join(';'));
    }

    const fileName = `repertoire-${new Date().toISOString().slice(0, 10)}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    writeAuditLog(req.user.sub, 'EXPORT', 'directory_contacts', null, { count: rows.length });
    return res.status(200).send(lines.join('\n'));
  });

  app.get('/api/people/search', authMiddleware, requirePermission('create-patient-record'), (req, res) => {
    const query = String(req.query.search ?? '').trim().toLowerCase();
    if (query.length < 2) {
      return res.json({ contacts: [] });
    }

    const isAdmin = req.userAccess?.role === 'admin' || req.userAccess?.profileId === SUPER_ADMIN_PROFILE_ID;

    // Seulement les comptes de ses cabinets (comme /api/practitioners).
    const visibleUsers = colleaguesCondition(req.userAccess, 'users');
    const userRows = db
      .prepare(
        `SELECT id, username, role, first_name, last_name
       FROM users
       WHERE is_active = 1 AND ${visibleUsers.clause}
       ORDER BY lower(last_name) ASC, lower(first_name) ASC, lower(username) ASC`
      )
      .all(...visibleUsers.params);

    const userContacts = userRows
      .map((row) => {
        const fullName = `${String(row.last_name ?? '').trim()} ${String(row.first_name ?? '').trim()}`.trim();
        const label = fullName || String(row.username ?? '').trim();
        return {
          id: Number(row.id),
          fullName: label,
          role: String(row.role ?? '').trim(),
          city: ''
        };
      })
      .filter((contact) =>
        [contact.fullName, contact.role]
          .map((value) => String(value ?? '').toLowerCase())
          .some((value) => value.includes(query))
      );
    const scopedOffices = getScopedOfficeOptions(req.userAccess, isAdmin);
    const allowedOfficeIds = scopedOffices
      .map((office) => Number(office.id))
      .filter((id) => Number.isInteger(id) && id > 0);

    let directoryRows = [];

    try {
      if (isAdmin) {
        directoryRows = db
          .prepare(
             `SELECT id, kind, first_name, last_name, organization, role, city, is_active
           FROM directory_contacts
           ORDER BY lower(last_name) ASC, lower(first_name) ASC, lower(organization) ASC, id ASC`
          )
          .all();
      } else if (allowedOfficeIds.length > 0) {
        const placeholders = allowedOfficeIds.map(() => '?').join(', ');
        directoryRows = db
          .prepare(
             `SELECT id, kind, first_name, last_name, organization, role, city, is_active
           FROM directory_contacts
           WHERE office_id IN (${placeholders})
           ORDER BY lower(last_name) ASC, lower(first_name) ASC, lower(organization) ASC, id ASC`
          )
          .all(...allowedOfficeIds);
      }
    } catch {
      // Keep suggestions working even if directory schema is not ready yet.
      directoryRows = [];
    }

    const directoryContacts = directoryRows
      .filter((row) => Number(row.is_active) === 1)
      .map((row) => {
        const firstName = String(row.first_name ?? '').trim();
        const lastName = String(row.last_name ?? '').trim();
        const organization = String(row.organization ?? '').trim();
        const fullName = `${lastName} ${firstName}`.trim() || organization;
        const role = String(row.role ?? '').trim() || (row.kind === 'company' ? 'Structure' : 'Contact');
        const city = String(row.city ?? '').trim();

        return {
          // Offset ids to avoid collisions with users in ng @for track contact.id.
          id: 1_000_000_000 + Number(row.id),
          fullName,
          role,
          city
        };
      })
      .filter((contact) =>
        [contact.fullName, contact.role, contact.city]
          .map((value) => String(value ?? '').toLowerCase())
          .some((value) => value.includes(query))
      );

    // scope=directory (champ médecin traitant) : le carnet seul, médecins en tête.
    const directoryOnly = req.query.scope === 'directory';
    const isDoctor = (/** @type {{ role: string }} */ contact) => /m[ée]decin|docteur/i.test(contact.role);
    const mergedContacts = directoryOnly
      ? [...directoryContacts.filter(isDoctor), ...directoryContacts.filter((contact) => !isDoctor(contact))]
      : [...directoryContacts, ...userContacts];
    const seenNames = new Set();
    const contacts = [];

    for (const contact of mergedContacts) {
      const key = `${contact.fullName.toLowerCase()}|${contact.role.toLowerCase()}`;
      if (seenNames.has(key)) {
        continue;
      }
      seenNames.add(key);
      contacts.push(contact);
      if (contacts.length >= 12) {
        break;
      }
    }

    return res.json({ contacts });
  });
}
