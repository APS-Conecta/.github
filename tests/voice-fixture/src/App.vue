<!-- SPDX-FileCopyrightText: 2026 APS Conecta -->
<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<template>
	<div>
		<p>Escribe tu nombre y elige una unidad.</p>
		<p>Escriban sus nombres: ustedes, el equipo, firman juntos.</p>
		<p>El Escribano y la Subasta no son verbos. Pide que escriba el informe.</p>
		<p>Si falta la palabra, ciérrala, declárala y reclasifícalos; quítalo o restáuralo. Si falla, avisa y agrega una fila.</p>
		<p>Elige Documentos, Escriba Virtual o Acciones; en la reunión: Escriba Virtual graba y Escriba Virtual resume.</p>
		<p>Cuando tu jefatura apruebe una solicitud o confirme una anulación, aparece aquí. Se revisa cada archivo que llegue o cambie en ella.</p>
		<p>Cierre de año: la apertura y cierre del registro.</p>
		<NcButton>Guardar</NcButton>
	</div>
</template>

<script>
export default {
	data: () => ({ hint: 'Elige tu ventanilla. Espera tu llamado.', admin: false, escriba: false }),
	mounted() { const shown = true, pulse = Date.now(); this.$emit('shown', shown && pulse) },
}
</script>
