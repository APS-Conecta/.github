<!-- SPDX-FileCopyrightText: 2026 APS Conecta -->
<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<template>
	<div>
		<p role="status">Sin conexión con el servidor. Reintentando…</p>
		<NcButton :disabled="saving" @click="save">
			<template #icon>
				<Spinner v-if="saving" in-button label="Guardando…" />
			</template>
			Guardar
		</NcButton>
		<Spinner v-if="loading" :label="t('intravox', 'Loading …')" />
		<p v-else>{{ t('intravox', 'Save') }}</p>
	</div>
</template>

<script>
import { h } from 'vue'
import { Spinner } from './aps/spinner.js'

export const Streets = () => h(Spinner, { label: 'Cargando las calles…' })
</script>
