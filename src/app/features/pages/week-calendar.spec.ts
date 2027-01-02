import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { ApiService } from '../../core/api.service';
import { AgendaSettings, DashboardEvent, LocalAgendaCalendar, OfficeOpeningHours } from '../../core/api.types';
import { inkOn, WeekCalendar } from './week-calendar';

// Semaine du lundi 4 au dimanche 10 janvier 2027.
const MONDAY = new Date(2027, 0, 4);
const HOURS = {
  monday: [{ start: '09:00', end: '12:00' }, { start: '14:00', end: '18:00' }],
  tuesday: [{ start: '10:00', end: '16:00' }],
  friday: [{ start: '07:30', end: '21:15' }]
} as unknown as OfficeOpeningHours;

describe('WeekCalendar, heures affichées', () => {
  let fixture: ComponentFixture<WeekCalendar>;
  let calendar: WeekCalendar;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [WeekCalendar],
      providers: [provideRouter([]), { provide: ApiService, useValue: {} }]
    });
    fixture = TestBed.createComponent(WeekCalendar);
    calendar = fixture.componentInstance;
    set({ settings: { showWeekend: true, slotDurationMinutes: 30, displayHeight: 20, defaultSessionDurationMinutes: 60, dayStartHour: 8, dayEndHour: 20, lunchStartHour: 12, lunchEndHour: 13 } as AgendaSettings });
    set({ selectedCalendars: [{ id: 1, officeId: 1 } as LocalAgendaCalendar], officeOpeningHoursById: { 1: HOURS } });
    calendar.referenceDate.set(MONDAY);
  });

  function set(inputs: Record<string, unknown>): void {
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
  }
  const shown = (): string => `${calendar.timeSlots()[0]} - ${calendar.timeSlots().at(-1)}`;

  it('3 jours : de la première ouverture à la dernière fermeture des jours affichés', () => {
    calendar.viewMode.set('three-days');
    expect(shown()).toBe('09:00 - 17:30');
    calendar.referenceDate.set(new Date(2027, 0, 5));
    expect(shown()).toBe('10:00 - 15:30');
  });

  it('semaine : élargie au-delà de 8 h et 20 h, à l\'heure pleine', () => {
    calendar.viewMode.set('week');
    expect(shown()).toBe('07:00 - 21:30');
    // Vendredi : fermé de 7 h à 7 h 30, puis de 21 h 15 à 22 h (20 px par demi-heure).
    expect(calendar.calendarData()[4].closedIntervals).toEqual([{ top: 0, height: 20 }, { top: 570, height: 30 }]);
  });

  it('jour : une ouverture avant 8 h ou après 20 h n\'est plus coupée', () => {
    calendar.viewMode.set('day');
    calendar.referenceDate.set(new Date(2027, 0, 8));
    expect(calendar.dayViewSlots()[0].time).toBe('07:30');
    expect(calendar.dayViewSlots().at(-1)?.time).toBe('20:30');
  });

  it('un rendez-vous hors horaires reste visible, à sa place', () => {
    calendar.viewMode.set('three-days');
    set({ events: [{ id: 1, start: '2027-01-04T19:00:00', patient: 'Essai', status: 'A confirmer' } as DashboardEvent] });
    expect(shown()).toBe('09:00 - 19:30');
    const [event] = calendar.calendarData()[0].positionedEvents;
    expect([event.top, event.height]).toEqual([400, 40]);
  });

  it('la journée entière tient dans la hauteur libre, sans dépasser le réglage du profil', () => {
    calendar.viewMode.set('three-days'); // 9 h - 18 h : 18 créneaux
    calendar.frameChrome.set(74);
    calendar.frameHeight.set(344);
    expect(calendar.rowHeight()).toBe(15);
    expect(calendar.totalHeight()).toBe(270);
    calendar.frameHeight.set(2000);
    expect(calendar.rowHeight()).toBe(20);
    calendar.frameHeight.set(100);
    expect(calendar.rowHeight()).toBe(10); // 20 px par séance d'une heure
  });

  it('sans horaires, ou jours tous fermés : bornes des réglages', () => {
    calendar.viewMode.set('three-days');
    calendar.referenceDate.set(new Date(2027, 0, 9));
    set({ officeOpeningHoursById: { 1: { ...HOURS, monday: [] } } });
    expect(shown()).toBe('08:00 - 19:30');
    set({ selectedCalendars: [] });
    expect(shown()).toBe('08:00 - 19:30');
  });
});

describe('WeekCalendar, samedi et dimanche', () => {
  let fixture: ComponentFixture<WeekCalendar>;
  let calendar: WeekCalendar;
  const open = [{ start: '09:00', end: '13:00' }];
  const weekday = { monday: open } as unknown as OfficeOpeningHours;
  const saturday = { monday: open, saturday: open } as unknown as OfficeOpeningHours;
  const sunday = { sunday: open } as unknown as OfficeOpeningHours;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [WeekCalendar],
      providers: [provideRouter([]), { provide: ApiService, useValue: {} }]
    });
    fixture = TestBed.createComponent(WeekCalendar);
    calendar = fixture.componentInstance;
    setup(weekday);
    calendar.referenceDate.set(MONDAY);
  });

  function set(inputs: Record<string, unknown>): void {
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
  }
  /** Un calendrier affiché par cabinet, chacun avec ses horaires. */
  function setup(...offices: OfficeOpeningHours[]): void {
    set({
      settings: { showWeekend: false, slotDurationMinutes: 30, displayHeight: 20, defaultSessionDurationMinutes: 60, dayStartHour: 8, dayEndHour: 20, lunchStartHour: 12, lunchEndHour: 13 } as AgendaSettings,
      selectedCalendars: offices.map((_, index) => ({ id: index + 1, officeId: index + 1 } as LocalAgendaCalendar)),
      officeOpeningHoursById: Object.fromEntries(offices.map((hours, index) => [index + 1, hours]))
    });
  }
  const week = (): number[] => { calendar.viewMode.set('week'); return calendar.calendarData().map((day) => day.dayNum); };
  const month = (): string => { calendar.viewMode.set('month'); return calendar.weekdayLabels().join(' '); };
  const booked = (date: string): void => set({ events: [{ id: 1, start: `${date}T10:00:00`, patient: 'Essai', status: 'A confirmer' } as DashboardEvent] });

  it('fermés le week-end : masqués, un jour de semaine fermé reste affiché', () => {
    expect(week()).toEqual([4, 5, 6, 7, 8]);
    expect(month()).toBe('Lun Mar Mer Jeu Ven');
  });

  it('ouvert le samedi : le samedi s\'affiche sans réglage, pas le dimanche', () => {
    setup(saturday);
    expect(week()).toEqual([4, 5, 6, 7, 8, 9]);
    expect(month()).toBe('Lun Mar Mer Jeu Ven Sam');
    expect(calendar.monthGrid().map((row) => row.length)).toEqual([6, 6, 6, 6, 6, 6]);
    expect(calendar.monthGrid()[1].map((day) => day.dayNum)).toEqual([4, 5, 6, 7, 8, 9]);
    calendar.viewMode.set('three-days');
    calendar.referenceDate.set(new Date(2027, 0, 8));
    expect(calendar.calendarData().map((day) => day.dayNum)).toEqual([8, 9]);
  });

  it('deux cabinets affichés : ouvert dans l\'un des deux suffit', () => {
    setup(saturday, sunday);
    expect(week()).toEqual([4, 5, 6, 7, 8, 9, 10]);
    expect(month()).toBe('Lun Mar Mer Jeu Ven Sam Dim');
  });

  it('un rendez-vous un dimanche fermé reste visible, et seulement cette semaine-là', () => {
    booked('2027-01-10');
    expect(week()).toEqual([4, 5, 6, 7, 8, 10]);
    expect(calendar.visibleEvents().length).toBe(1);
    expect(month()).toBe('Lun Mar Mer Jeu Ven Dim');
    expect(calendar.visibleEvents().length).toBe(1);
    calendar.viewMode.set('three-days');
    calendar.referenceDate.set(new Date(2027, 0, 8));
    expect(calendar.calendarData().map((day) => day.dayNum)).toEqual([8, 10]);
    calendar.referenceDate.set(new Date(2027, 0, 11));
    expect(week()).toEqual([11, 12, 13, 14, 15]);
  });

  it('cabinet sans horaires, ou aucun cabinet connu : le week-end reste masqué, sauf réglage du profil', () => {
    setup({} as OfficeOpeningHours);
    expect(week()).toEqual([4, 5, 6, 7, 8]);
    set({ selectedCalendars: [] });
    expect(week()).toEqual([4, 5, 6, 7, 8]);
    set({ settings: { ...calendar.settings(), showWeekend: true } });
    expect(week()).toEqual([4, 5, 6, 7, 8, 9, 10]);
    expect(month()).toBe('Lun Mar Mer Jeu Ven Sam Dim');
  });
});

describe('étiquette d\'heure', () => {
  it('reste lisible sur une couleur foncée comme sur une couleur pâle', () => {
    expect(inkOn('#1f3b63')).toBe('#ffffff');
    expect(inkOn('#c1d9db')).toBe('#0c1117');
  });
});
