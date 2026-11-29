export enum RequestSource {
  ADMIN_PANEL = 'panel-app',
  DELIVERY_APP = 'delivery-app',
  CUSTOMER_APP = 'customer-app',
}

/**
 * La aplicación que hace el pedido, por su cabecera `X-Client-Source`, o
 * `null` si falta o no es una de las tres.
 */
export function requestSourceDe(cabecera: unknown): RequestSource | null {
  switch (cabecera) {
    case 'panel-app':
      return RequestSource.ADMIN_PANEL;
    case 'customer-app':
      return RequestSource.CUSTOMER_APP;
    case 'delivery-app':
    case 'driver-app': // alias: la app chofer manda 'driver-app'
      return RequestSource.DELIVERY_APP;
    default:
      return null;
  }
}
