import { todayInSaoPaulo, updateProfileSchema } from '@fincontrol/shared';
import { Router } from 'express';
import { authOf } from '../../http/auth';
import { parse } from '../../http/validate';
import type { DataExporter } from './data-export';
import { PENDING_DELETION, type ProfileService } from './profile.service';

export function profileRouter(service: ProfileService, dataExport: DataExporter, clock: () => Date): Router {
  const r = Router();
  r.get('/', async (_req, res) => {
    res.json(await service.get(authOf(res)));
  });
  r.patch('/', async (req, res) => {
    res.json(await service.update(authOf(res), parse(updateProfileSchema, req.body)));
  });
  r.delete('/', async (_req, res) => {
    if ((await service.deleteAccount(authOf(res).userId)) === 'pending') {
      res.status(202).json({ status: 'pending', detail: PENDING_DELETION });
      return;
    }
    res.status(204).end();
  });
  r.get('/export', async (_req, res) => {
    const filename = `fincontrol-meus-dados-${todayInSaoPaulo(clock())}.json`;
    res.set({ 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="${filename}"` });
    res.send(await dataExport.export(authOf(res).userId));
  });
  return r;
}
