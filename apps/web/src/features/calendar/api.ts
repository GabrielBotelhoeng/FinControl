import { addMonthsToYm, monthOf, type CalendarDTO, type YearMonth } from '@fincontrol/shared';
import { useQuery } from '@tanstack/react-query';
import type { ApiClient } from '../../lib/api-client';
import { useApi } from '../../lib/api-context';
import { monthParam } from '../../lib/month-param';

/** O mesmo limite da API (CALENDAR_MAX_MONTHS_AHEAD): as recorrências só existem até hoje + 366 dias. */
export const lastCalendarMonth = (today: string): YearMonth => addMonthsToYm(monthOf(today), 11);

/** O mês em que a tela abre: o `?mes=` do endereço, se valer, ou o atual. */
export const calendarMonth = (params: URLSearchParams, today: string) => monthParam(params, monthOf(today), lastCalendarMonth(today));

export const calendarQuery = (api: ApiClient, month: YearMonth) => ({
  queryKey: ['calendar', month],
  queryFn: () => api.get<CalendarDTO>('/calendar', { month }),
});

export function useCalendar(month: YearMonth) {
  return useQuery(calendarQuery(useApi(), month));
}
