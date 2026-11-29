import { INCR_CON_VENCIMIENTO, RedisService } from './redis.service';

describe('RedisService · incrWithExpire atómico', () => {
  let client: { eval: jest.Mock; incr: jest.Mock; expire: jest.Mock };
  let service: RedisService;

  beforeEach(() => {
    client = {
      eval: jest.fn().mockResolvedValue(1),
      incr: jest.fn(),
      expire: jest.fn(),
    };
    service = Object.assign(Object.create(RedisService.prototype), {
      client,
    }) as RedisService;
  });

  it('incrementa y fija el TTL en un solo EVAL, sin INCR y EXPIRE sueltos', async () => {
    client.eval.mockResolvedValue(3);
    expect(await service.incrWithExpire('clave', 60)).toBe(3);
    expect(client.eval).toHaveBeenCalledTimes(1);
    expect(client.eval).toHaveBeenCalledWith(
      INCR_CON_VENCIMIENTO,
      1,
      'clave',
      '60',
    );
    expect(client.incr).not.toHaveBeenCalled();
    expect(client.expire).not.toHaveBeenCalled();
  });

  it('el script pone el vencimiento la primera vez y repone el de una clave sin TTL, no el de cada incremento', () => {
    expect(INCR_CON_VENCIMIENTO).toContain("redis.call('INCR', KEYS[1])");
    expect(INCR_CON_VENCIMIENTO).toContain('cuenta == 1');
    expect(INCR_CON_VENCIMIENTO).toContain("redis.call('TTL', KEYS[1]) < 0");
    expect(INCR_CON_VENCIMIENTO).toContain(
      "redis.call('EXPIRE', KEYS[1], ARGV[1])",
    );
  });

  it('devuelve un número aunque Redis conteste otra cosa legible como número', async () => {
    client.eval.mockResolvedValue('7');
    expect(await service.incrWithExpire('clave', 60)).toBe(7);
  });
});

describe('RedisService · setexSiNoExiste', () => {
  it('guarda con valor, TTL y NX en un solo SET y dice si lo guardó', async () => {
    const client = { set: jest.fn().mockResolvedValueOnce('OK') };
    const service = Object.assign(Object.create(RedisService.prototype), {
      client,
    }) as RedisService;

    expect(await service.setexSiNoExiste('k', 60, 'v')).toBe(true);
    client.set.mockResolvedValueOnce(null);
    expect(await service.setexSiNoExiste('k', 60, 'otro')).toBe(false);
    expect(client.set).toHaveBeenNthCalledWith(1, 'k', 'v', 'EX', 60, 'NX');
  });
});
