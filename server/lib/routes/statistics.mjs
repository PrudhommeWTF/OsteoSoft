// Statistiques : calcul d'un graphique et graphiques enregistrés.
//
// Extrait de server/index.mjs sans changement de comportement. L'ordre des routes est celui
// d'avant ; ce qui sert aussi à d'autres domaines reste dans index.mjs et arrive par `deps`.

import { z } from 'zod';
import { getAccessibleBillingOfficeIds } from '../access.mjs';
import { createStatisticsService, isValidChartDefinition } from '../statistics.mjs';
import { normalizePatientSexLabel, normalizePersonNameKey } from '../patients.mjs';

/** @param {import('express').Express} app @param {Record<string, any>} deps */
export function registerStatisticsRoutes(app, deps) {
  const {
    authMiddleware, buildConsultationReasonItemsMap, buildConsultationSectionsMap, buildPatientAntecedentsMap, db,
    decryptSensitiveField, getBillingOfficeOptions, parsePatientNotesFromCipher, requirePermission, writeAuditLog
  } = deps;

  // Statistiques et graphiques personnels (server/lib/statistics.mjs).
  const { computeStatistics, listCharts, saveChart, deleteChart } = createStatisticsService(db, {
    decryptSensitiveField,
    normalizePersonNameKey,
    parsePatientNotesFromCipher,
    normalizePatientSexLabel,
    getBillingOfficeOptions,
    buildPatientAntecedentsMap,
    buildConsultationSectionsMap,
    buildConsultationReasonItemsMap
  });

  const statisticsChartDefinitionSchema = z.object({
    measure: z.string(),
    dimension: z.string(),
    split: z.string().nullish(),
    display: z.string(),
    compare: z.boolean().optional()
  }).refine(isValidChartDefinition, 'Ce graphique ne peut pas être calculé.');
  const statisticsDaySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((day) => !Number.isNaN(Date.parse(day)));
  const statisticsQuerySchema = z.object({
    from: statisticsDaySchema,
    to: statisticsDaySchema,
    officeId: z.number().int().positive().nullable(),
    practitionerId: z.number().int().positive().nullable(),
    charts: z.array(statisticsChartDefinitionSchema).max(200)
  }).refine(({ from, to }) => from <= to && Date.parse(to) - Date.parse(from) < 31 * 366 * 86_400_000, 'La date de fin doit suivre la date de début, sur 30 ans au plus.');
  const statisticsChartSchema = z.object({
    title: z.string().trim().min(1).max(80),
    shared: z.boolean(),
    officeId: z.number().int().positive().nullable(),
    definition: statisticsChartDefinitionSchema
  }).refine(({ shared, officeId }) => !shared || officeId != null, 'Choisissez le cabinet avec lequel partager ce graphique.');

  /** Corps validé, ou null quand la réponse 400 est déjà envoyée. */
  function parseStatisticsBody(schema, req, res) {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ message: 'Demande invalide', errors: parsed.error.issues });
      return null;
    }
    return parsed.data;
  }

  // POST : la liste des graphiques à calculer tient mal dans une adresse. La base n'est que lue.
  app.post('/api/statistics/query', authMiddleware, requirePermission('read-advanced-statistics'), (req, res) => {
    const query = parseStatisticsBody(statisticsQuerySchema, req, res);
    if (!query) return undefined;
    const payload = computeStatistics({ userId: req.user.sub, access: req.userAccess, ...query });
    writeAuditLog(req.user.sub, 'READ_DASHBOARD', 'statistics', null, {
      officeId: query.officeId, practitionerId: payload.scope.practitionerId, from: query.from, to: query.to
    });
    return res.json(payload);
  });

  app.get('/api/statistics/charts', authMiddleware, requirePermission('read-advanced-statistics'), (req, res) => {
    const officeId = Number(req.query.officeId);
    return res.json({ charts: listCharts(req.user.sub, req.userAccess, Number.isInteger(officeId) && officeId > 0 ? officeId : null) });
  });

  /** Crée ou modifie un graphique personnel. Le partage est limité à un cabinet de la personne. */
  function saveStatisticsChart(req, res, id) {
    const chart = parseStatisticsBody(statisticsChartSchema, req, res);
    if (!chart) return undefined;
    if (chart.officeId != null && !getAccessibleBillingOfficeIds(req.userAccess).includes(chart.officeId)) {
      return res.status(403).json({ message: 'Cabinet inaccessible' });
    }
    const savedId = saveChart(req.user.sub, id, chart);
    if (savedId == null) return res.status(404).json({ message: 'Graphique introuvable' });
    writeAuditLog(req.user.sub, id == null ? 'CREATE' : 'UPDATE', 'statistics_charts', String(savedId), { shared: chart.shared, officeId: chart.officeId });
    return res.status(id == null ? 201 : 200).json({ id: savedId });
  }

  app.post('/api/statistics/charts', authMiddleware, requirePermission('read-advanced-statistics'), (req, res) => saveStatisticsChart(req, res, null));
  app.put('/api/statistics/charts/:id', authMiddleware, requirePermission('read-advanced-statistics'), (req, res) => saveStatisticsChart(req, res, Number(req.params.id)));

  app.delete('/api/statistics/charts/:id', authMiddleware, requirePermission('read-advanced-statistics'), (req, res) => {
    if (!deleteChart(req.user.sub, req.userAccess, Number(req.params.id))) return res.status(404).json({ message: 'Graphique introuvable' });
    writeAuditLog(req.user.sub, 'DELETE', 'statistics_charts', String(req.params.id), {});
    return res.status(204).end();
  });
}
