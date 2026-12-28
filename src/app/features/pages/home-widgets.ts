import { StatisticsChartDefinition } from '../../core/api.types';

export type HomeColumn = 'main' | 'side';
/** Identifiants dans l'ordre d'affichage : colonne large, puis colonne étroite. */
export type HomeLayout = Record<HomeColumn, string[]>;
export type HomeWidget = { id: string; title: string; hint: string; icon: string; column: HomeColumn; chart?: StatisticsChartDefinition };

const chart = (measure: string, dimension: string, display: StatisticsChartDefinition['display'], extra: Partial<StatisticsChartDefinition> = {}): StatisticsChartDefinition =>
  ({ measure, dimension, display, split: null, ...extra });

export const DEFAULT_HOME_LAYOUT: HomeLayout = { main: ['agenda', 'monthly'], side: ['payments', 'ages', 'team'] };

/** La banque. Ceux qui portent un graphique demandent le droit de voir les statistiques. */
export const HOME_WIDGETS: readonly HomeWidget[] = [
  { id: 'agenda', title: 'Agenda du jour', hint: 'Vos rendez-vous d’aujourd’hui, avec un bouton pour commencer la consultation.', icon: 'fa-calendar-day', column: 'main' },
  { id: 'upcoming', title: 'Les 7 prochains jours', hint: 'Les rendez-vous à venir, à partir de demain.', icon: 'fa-calendar-week', column: 'side' },
  { id: 'recall', title: 'À recontacter', hint: 'Absents ou annulés depuis 30 jours, sans autre rendez-vous depuis.', icon: 'fa-phone', column: 'side' },
  { id: 'recent', title: 'Derniers patients vus', hint: 'Pour retrouver une fiche récente sans la chercher.', icon: 'fa-clock-rotate-left', column: 'side' },
  { id: 'payments', title: 'Paiements en attente', hint: 'Les factures et consultations qui restent à régler.', icon: 'fa-hourglass-half', column: 'side' },
  { id: 'monthly', title: 'Consultations par mois', hint: 'Les 12 derniers mois.', icon: 'fa-chart-column', column: 'main' },
  { id: 'ages', title: 'Répartition patients', hint: 'Vos patients par âge et par sexe.', icon: 'fa-chart-pie', column: 'side' },
  { id: 'team', title: 'Équipe & rétrocessions', hint: 'Les praticiens du cabinet.', icon: 'fa-people-group', column: 'side' },
  { id: 'revenue', title: 'Recettes encaissées', hint: '12 mois, comparés à l’année d’avant.', icon: 'fa-euro-sign', column: 'main', chart: chart('collected', 'time', 'line', { compare: true }) },
  { id: 'new-patients', title: 'Nouveaux patients', hint: '12 mois, comparés à l’année d’avant.', icon: 'fa-user-plus', column: 'main', chart: chart('newPatients', 'time', 'line', { compare: true }) },
  { id: 'reasons', title: 'Motifs de consultation', hint: 'Les plus fréquents sur 12 mois.', icon: 'fa-list-ol', column: 'side', chart: chart('consultations', 'reason', 'list') },
  { id: 'referral', title: 'Comment vos nouveaux patients vous ont connu', hint: 'Bouche-à-oreille, confrères, internet, sur 12 mois.', icon: 'fa-comments', column: 'side', chart: chart('newPatients', 'referral', 'list') },
  { id: 'weekdays', title: 'Jours les plus chargés', hint: 'Vos consultations du lundi au dimanche, sur 12 mois.', icon: 'fa-chart-simple', column: 'side', chart: chart('consultations', 'weekday', 'bar') },
  { id: 'missed', title: 'Rendez-vous manqués', hint: 'Part des patients absents, mois par mois.', icon: 'fa-user-xmark', column: 'side', chart: chart('missedRate', 'time', 'line', { compare: true }) }
];

export function removeWidget({ main, side }: HomeLayout, id: string): HomeLayout {
  return { main: main.filter((item) => item !== id), side: side.filter((item) => item !== id) };
}

/** Pose un widget (déjà sur la page ou venu de la banque) avant un autre, ou en fin de colonne. */
export function placeWidget(layout: HomeLayout, id: string, column: HomeColumn, beforeId: string | null): HomeLayout {
  if (id === beforeId) return layout;
  const next = removeWidget(layout, id);
  const at = beforeId === null ? -1 : next[column].indexOf(beforeId);
  next[column].splice(at < 0 ? next[column].length : at, 0, id);
  return next;
}
