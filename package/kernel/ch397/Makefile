include $(TOPDIR)/rules.mk
include $(INCLUDE_DIR)/kernel.mk

PKG_NAME:=ch397
PKG_VERSION:=1.5
PKG_RELEASE:=1

PKG_SOURCE_PROTO:=git
PKG_SOURCE_URL:=https://github.com/WCHSoftGroup/ch397_linux.git
PKG_SOURCE_DATE:=2025-04-30
PKG_SOURCE_VERSION:=3f2cf6fd53330d8a3d9c9cb52afcebe5d4533437
PKG_MIRROR_HASH:=skip

PKG_BUILD_DIR:=$(KERNEL_BUILD_DIR)/$(PKG_NAME)

include $(INCLUDE_DIR)/package.mk

define KernelPackage/ch397
  SUBMENU:=USB Support
  TITLE:=WCH CH396/CH397 USB 10/100 Ethernet (vendor driver)
  DEPENDS:=+kmod-usb-net
  FILES:=$(PKG_BUILD_DIR)/driver/ch397.ko
  AUTOLOAD:=$(call AutoLoad,30,ch397,1)
endef

define KernelPackage/ch397/description
  Vendor driver for WCH CH336/339/396/397 USB ethernet.
  Reads real PHY speed and duplex instead of the cdc_ether default.
endef

define Build/Compile
	$(KERNEL_MAKE) M="$(PKG_BUILD_DIR)/driver" modules
endef

$(eval $(call KernelPackage,ch397))
