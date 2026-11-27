import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { EmailService } from './email.service';
import { RoleType } from '../common/constants/role-type.enum';
import {
  EVENTO_USUARIO_REGISTRADO,
  UsuarioRegistradoEvent,
} from '../registro/events/usuario-registrado.event';

/**
 * El correo de verificación de la cuenta de un cliente nuevo. Va después de
 * confirmada el alta (el evento sale cuando la transacción ya cerró) y no
 * bloquea el uso: un correo que no sale nunca deshace un alta.
 */
@Injectable()
export class VerificacionDeCorreoListener {
  constructor(private readonly emailService: EmailService) {}

  @OnEvent(EVENTO_USUARIO_REGISTRADO)
  async handle(evento: UsuarioRegistradoEvent): Promise<void> {
    if (evento.rol !== RoleType.CUSTOMER) return;
    await this.emailService.sendVerificationEmail(
      evento.email,
      evento.fullName,
    );
  }
}
