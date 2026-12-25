<!-- SPDX-FileCopyrightText: 2026 APS Conecta -->
<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
# Guía

Este sitio te habla de «tú», nunca de «usted».

1. Escribe tu nombre.
2. Elige **Escriba Virtual** en la navegación.

«Escriba
Virtual» graba la reunión y te deja el acta.

Una vez inicializada la colección, el uso normal de esta API implica que el script:

- haga una solicitud OCS para obtener una lista de documentos que se han creado, modificado y compartido,
- haga solicitudes OCS para obtener el contenido de los documentos de la lista,
- indexe el contenido en el motor de búsqueda y haga una solicitud OCS para confirmarlo,

Puede parecer que son errores, pero desaparecerán en cuanto se reinicie o recargue `mod_php` / fpm.
