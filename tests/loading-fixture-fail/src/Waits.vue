<!-- SPDX-FileCopyrightText: 2026 APS Conecta -->
<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<template>
	<div>
		<p v-if="loading">Cargando…</p>
		<NcButton :disabled="saving">{{ saving ? 'Guardando…' : 'Guardar' }}</NcButton>
		<span v-if="streets">
			Cargando las calles…
		</span>
	</div>
</template>
