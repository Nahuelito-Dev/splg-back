import type { Repository } from 'typeorm';
import { llamada } from '../testing/llamadas';
import type { RedisService } from '../../redis/redis.service';
import { LeadStatus } from '../domain/lead.enums';
import type { Lead } from '../entities/lead.entity';
import type { LeadNoticesService } from './lead-notices.service';
import {
  HORAS_SIN_TOCAR,
  LeadReminderCron,
  MAX_RECORDATORIOS_POR_CORRIDA,
} from './lead-reminder.cron';

const AHORA = new Date('2026-12-05T12:00:00Z');

function montar(pendientes: Array<Partial<Lead>> = []) {
  const leads = { find: jest.fn().mockResolvedValue(pendientes) };
  const avisos = { recordarSinTocar: jest.fn() };
  const redis = {
    withLock: jest.fn(
      async (_clave: string, _ttl: number, fn: () => Promise<unknown>) => ({
        obtenido: true as const,
        valor: await fn(),
      }),
    ),
  };
  const cron = new LeadReminderCron(
    leads as unknown as Repository<Lead>,
    avisos as unknown as LeadNoticesService,
    redis as unknown as RedisService,
  );
  return { cron, leads, avisos, redis };
}

describe('LeadReminderCron', () => {
  it('avisa de cada lead nuevo con 24 horas o más sin tocar', async () => {
    const m = montar([{ leadId: 'a' }, { leadId: 'b' }]);
    const resultado = await m.cron.barrer(AHORA);
    expect(resultado).toEqual({ reminded: 2 });
    expect(m.avisos.recordarSinTocar).toHaveBeenCalledTimes(2);
  });

  it('busca sólo los «new» con actividad anterior al corte de 24 horas', async () => {
    const m = montar();
    await m.cron.barrer(AHORA);
    const donde = llamada(m.leads.find, 0)[0] as {
      where: { status: LeadStatus; lastActivityAt: { _value: Date } };
      take: number;
    };
    expect(donde.where.status).toBe(LeadStatus.NEW);
    expect(donde.where.lastActivityAt._value.getTime()).toBe(
      AHORA.getTime() - HORAS_SIN_TOCAR * 3_600_000,
    );
    expect(donde.take).toBe(MAX_RECORDATORIOS_POR_CORRIDA);
  });

  it('sin pendientes no avisa de nada', async () => {
    const m = montar();
    await expect(m.cron.barrer(AHORA)).resolves.toEqual({ reminded: 0 });
    expect(m.avisos.recordarSinTocar).not.toHaveBeenCalled();
  });

  it('corre bajo el cerrojo distribuido', async () => {
    const m = montar([{ leadId: 'a' }]);
    await m.cron.recordar();
    expect(m.redis.withLock).toHaveBeenCalledWith(
      LeadReminderCron.CERROJO,
      LeadReminderCron.CERROJO_TTL_MS,
      expect.any(Function),
    );
    expect(m.avisos.recordarSinTocar).toHaveBeenCalledTimes(1);
  });

  it('si otra instancia tiene el cerrojo no hace nada', async () => {
    const m = montar([{ leadId: 'a' }]);
    m.redis.withLock.mockResolvedValue({ obtenido: false } as never);
    await expect(m.cron.recordar()).resolves.toBeUndefined();
    expect(m.avisos.recordarSinTocar).not.toHaveBeenCalled();
  });

  it('si la corrida falla lo registra y no propaga', async () => {
    const m = montar();
    m.leads.find.mockRejectedValue(new Error('base caída'));
    await expect(m.cron.recordar()).resolves.toBeUndefined();
  });
});
