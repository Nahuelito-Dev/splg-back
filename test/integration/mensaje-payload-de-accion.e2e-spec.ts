/**
 * `CHK_message_payload_texto` contra Postgres real: un mensaje de texto sólo
 * puede llevar `payload` nulo o `{ "action": "<texto>" }`; cualquier otra
 * forma la rechaza la base.
 */
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { ConversationFactory } from '../../src/chat/application/conversation-factory';
import { MessageWriter } from '../../src/chat/application/message-writer';
import {
  Channel,
  MessageKind,
  MessageVisibility,
  Party,
} from '../../src/chat/domain/chat.enums';
import { TestEnv, createTestApp } from './setup/test-env';
import { sembrarEscenario } from './matriz-http/matriz';

describe('Base: payload de un mensaje de texto (CHK_message_payload_texto)', () => {
  let env: TestEnv;
  let messageId: string;
  const ds = () => env.app.get(DataSource);

  beforeAll(async () => {
    env = await createTestApp();
    const e = await sembrarEscenario(env.app);
    const fabrica = env.app.get(ConversationFactory);
    const writer = env.app.get(MessageWriter);
    messageId = await ds().transaction(async (manager) => {
      const chat = await fabrica.crear(manager, {
        distributorId: e.distA.id,
        channel: Channel.PLATFORM_CHAT,
        subject: null,
        createdByUserId: e.adminA.userId,
        assignedToUserId: null,
      });
      const r = await writer.escribir(manager, {
        conversationId: chat.conversationId,
        distributorId: chat.distributorId,
        senderParty: Party.COMPANY,
        senderUserId: e.adminA.userId,
        clientMessageId: randomUUID(),
        kind: MessageKind.TEXT,
        visibility: MessageVisibility.ALL,
        body: 'Hola',
        payload: null,
        systemCode: null,
        templateKey: null,
      });
      return r.message.messageId;
    });
  }, 300000);

  afterAll(async () => {
    await env?.cleanup();
  });

  /** Pone `payload` al mensaje en una transacción que siempre se revierte. */
  const poner = async (payload: string | null): Promise<void> => {
    const qr = ds().createQueryRunner();
    await qr.connect();
    await qr.startTransaction();
    try {
      await qr.query(
        `INSERT INTO "message" SELECT (jsonb_populate_record(m, jsonb_build_object(
           'message_id', gen_random_uuid(), 'seq', 999,
           'client_message_id', gen_random_uuid()::text, 'payload', $2::jsonb))).*
         FROM "message" m WHERE m."message_id" = $1`,
        [messageId, payload],
      );
    } finally {
      await qr.rollbackTransaction();
      await qr.release();
    }
  };

  it('acepta payload nulo y { action: texto }', async () => {
    await expect(poner(null)).resolves.toBeUndefined();
    await expect(poner('{"action":"talk_to_person"}')).resolves.toBeUndefined();
  });

  it.each([
    ['otra clave además de action', '{"action":"x","ai":{"model":null}}'],
    ['otra clave sola', '{"senderLabel":"Ana"}'],
    ['action que no es texto', '{"action":1}'],
    ['objeto vacío', '{}'],
    ['un arreglo', '["action"]'],
  ])('rechaza %s', async (_caso, payload) => {
    await expect(poner(payload)).rejects.toMatchObject({
      code: '23514',
      constraint: 'CHK_message_payload_texto',
    });
  });
});
