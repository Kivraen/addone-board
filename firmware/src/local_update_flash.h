#pragma once

#include <Arduino.h>
#include <esp_ota_ops.h>

#include "local_update.h"

// LocalUpdate::Flash on the board: the update slot that is not running.
class LocalUpdateFlash : public LocalUpdate::Flash {
public:
  size_t capacity() override {
    slot_ = esp_ota_get_next_update_partition(nullptr);
    return slot_ ? slot_->size : 0;
  }
  // Erases as it writes, so the lights and the hotspot keep running.
  bool begin(size_t) override { return slot_ && esp_ota_begin(slot_, OTA_WITH_SEQUENTIAL_WRITES, &handle_) == ESP_OK; }
  bool write(const uint8_t* data, size_t length) override { return esp_ota_write(handle_, data, length) == ESP_OK; }
  bool finish() override { return esp_ota_end(handle_) == ESP_OK; }  // checks the image's own SHA-256
  void abort() override { esp_ota_abort(handle_); }
  bool activate() override { return esp_ota_set_boot_partition(slot_) == ESP_OK; }
  uint32_t random() override { return esp_random(); }

private:
  const esp_partition_t* slot_ = nullptr;
  esp_ota_handle_t handle_ = 0;
};
