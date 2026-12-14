<!-- SPDX-FileCopyrightText: 2026 APS Conecta -->
<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<template>
	<div>
		<p>Escribe tu nombre y elige una unidad.</p>
		<p>Escriban sus nombres: ustedes, el equipo, firman juntos.</p>
		<p>El Escribano y la Subasta no son verbos. Pide que escriba el informe.</p>
		<NcButton>Guardar</NcButton>
	</div>
</template>

<script>
export default {
	data: () => ({ hint: 'Elige tu ventanilla. Espera tu llamado.' }),
}
</script>
