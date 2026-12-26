<!-- SPDX-FileCopyrightText: 2026 APS Conecta -->
<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<template>
	<p v-if="offline" role="status">
		Sin conexión con el servidor.
		<!-- loading-check: status line -->
		Reintentando…
	</p>
</template>
