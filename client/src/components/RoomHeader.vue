<script setup>
import RoomControls from './RoomControls.vue';

// A single slim line: the room's name, a note only when the room is waiting on someone, and a call
// button and cog on the right. Who is here lives in the rail. On a phone the topbar carries the same
// controls, so this strip is not shown.
defineProps({
  house: { type: Object, required: true },
  room: { type: Object, required: true },
});
</script>

<template>
  <header class="room-head hide-phone">
    <h1 class="room-head-name" :title="room.purpose || undefined">{{ room.name }}</h1>
    <RoomControls :house="house" :room="room" />
  </header>
</template>
