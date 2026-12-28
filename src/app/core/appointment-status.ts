import type { Attendance, AttendanceDetail } from './api.types';

type AppointmentStatus = { status: string; attendanceDetail: AttendanceDetail | null };

/** Valeurs du choix « Présence », avec l'icône qui les rappelle dans l'agenda. */
export const ATTENDANCE_OPTIONS: ReadonlyArray<{ value: Attendance; label: string; icon: string }> = [
  { value: 'present', label: 'Venu', icon: 'fa-solid fa-circle-check' },
  { value: 'late', label: 'Venu en retard', icon: 'fa-solid fa-clock' },
  { value: 'absent', label: 'Absent', icon: 'fa-solid fa-circle-xmark' },
  { value: 'excused', label: 'Absent excusé', icon: 'fa-solid fa-comment-dots' }
];

/** Présence notée, ou null. La précision ne vaut qu'avec le statut qui lui correspond. */
export function attendanceOf({ status, attendanceDetail }: AppointmentStatus): Attendance | null {
  if (status === 'Absent') return attendanceDetail === 'excused' ? 'excused' : 'absent';
  if (status === 'Termine') return attendanceDetail === 'late' ? 'late' : 'present';
  return null;
}

/** Absence ou retard à signaler dans l'agenda ; null pour une présence ordinaire ou rien de noté. */
export function attendanceMark(appointment: AppointmentStatus): { label: string; icon: string } | null {
  const attendance = attendanceOf(appointment);
  return ATTENDANCE_OPTIONS.find((option) => option.value === attendance && option.value !== 'present') ?? null;
}

const STATUS_LABELS: Record<string, string> = { 'A confirmer': 'À confirmer', Termine: 'Terminé', Annule: 'Annulé' };

export function appointmentStatusLabel(appointment: AppointmentStatus): string {
  return attendanceMark(appointment)?.label ?? STATUS_LABELS[appointment.status] ?? appointment.status;
}
